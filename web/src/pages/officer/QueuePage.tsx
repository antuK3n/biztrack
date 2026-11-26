import { useEffect, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { InboxIcon } from '../../components/icons'
import { InspectorNameField } from '../../components/InspectorNameField'
import { EmptyState, ErrorState, SkeletonList } from '../../components/ui/primitives'
import { PageTitle, SortFilter, type SortFilterOption } from '../../components/ui/Proto'
import { toApiError } from '../../lib/api'
import { applications, assignments } from '../../lib/resources'
import { formatDate, formatDateTime } from '../../lib/format'
import {
  TONE_CLASSES,
  applicationStatusMeta,
  clearanceStatusMeta,
  filingStatusMeta,
} from '../../lib/status'
import { useAsync } from '../../lib/useAsync'
import { useAuth } from '../../stores/auth'
import { MarkPaidDialog } from './MarkPaidDialog'
import { RejectReceiptDialog } from './RejectReceiptDialog'
import type {
  ApplicationListItem,
  QueueSummary,
  ApplicationStatus,
  ApplicationType,
  Assignment,
  PageMeta,
} from '../../lib/types'

/*
 * Manage Applications (PDF p61/p80) — the officer queue. A table with pinned
 * Business and Actions columns from 640px up (client, 19 October 2026), and
 * stacked cards on a phone; see `QueueTable`.
 */

type Tab = 'all' | 'approval' | 'payment' | 'inspection' | 'final'

/**
 * The stages, in the order the flow visits them (docs/application-flow-2026-09.md):
 * For Approval → Pending Payment → the other permits (reviewed, then inspected)
 * → BPLO's Final Approval.
 *
 * For Approval opens, and still is not first in the row. The officer's work
 * starts there — nothing on the payment stage is actionable by an officer at all
 * (see the note on the row that cannot be opened) — and landing every officer on
 * a tab they can only read would be a worse screen than the one this fixes. The
 * row is ordered by the process; the default is ordered by the job.
 *
 * ── What these four replaced, and why three tabs were not enough ──────────
 *
 * They were Pending Payment / For Approval / For Inspection, filtering on
 * `submitted`, `under_review` and `for_inspection`. All three of those statuses
 * were deleted on 6 September 2026, so every tab matched nothing and the whole
 * queue was empty however many filings were waiting.
 *
 * Rebuilding it needed a fourth, because BPLO now acts TWICE — once on the main
 * form before payment, once on the whole application after every other permit is
 * in — and those two acts are different work at opposite ends of the process.
 * Folding them into one tab would put a form nobody has paid for next to an
 * application waiting only on a signature.
 */
/*
 * The client's §10 sections. "All" first and selected by default: an officer
 * arriving at the screen should see the office's work, not an empty list under
 * a narrowing they did not choose.
 */
const HOLDER_PILLS: { value: '' | 'unassigned' | 'mine' | 'others'; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'unassigned', label: 'Unassigned' },
  { value: 'mine', label: 'My assigned' },
  { value: 'others', label: 'Assigned to others' },
]

/** What each section is a list OF, said under the pills while it is chosen. */
/*
 * ── Five entries, and no officer is shown all five ───────────────────────
 *
 * Ordered by the flow, so whichever four an officer gets read left to right
 * in the order the work happens. `gathering` and `inspection` occupy the
 * same position deliberately: they are the same stage of the filing seen
 * from two seats, and no seat sees both.
 *
 * The client, at the BPLO account, 17 September 2026: *"There should be no
 * For Inspection anymore since BPLO does not have that. There should be
 * Awaiting Other Permits too."* Both halves were already true in the code
 * and neither reached the screen — INSPECTION_STATUSES' own note says "BPLO
 * never appears, and needs no special case", so BPLO was being offered a tab
 * that could not ever hold a row, while the one stage BPLO waits through had
 * no tab at all.
 *
 * It also retires the other answer to the same report. `awaiting_other_permits`
 * was folded into FINAL_STATUSES so that BPLO's rows appeared SOMEWHERE; a
 * tab of its own is what the client asked for and says which of the two
 * stages a row is at, which one tab holding both could not.
 */
const TABS: { value: Tab; label: string; officeLabel?: string }[] = [
  /*
   * ── The two captions became one ────────────────────────────────────────
   *
   * This tab read "For Initial Approval" for BPLO and "For Approval" for a
   * clearance office, because BPLO approves a filing twice and an office
   * approves its permit once — the client read the wrong one off the sanitary
   * account on 17 September 2026: *"This is still sanitary's account, so why
   * there is Initial Approval? It should be For Approval only."*
   *
   * On 24 September they took "initial" out of BPLO's seat too, so both now
   * say the same thing and the override is gone. See ApplicationStatus for
   * why the word stopped earning its place.
   *
   * `officeLabel` stays on the type with no current user. The two seats have
   * genuinely diverged once and can again — BPLO sees stages an office never
   * does — and an optional field costs less than rediscovering that a second
   * TABS array drifts.
   */
  /*
   * ── Every stage at once ─────────────────────────────────────────────────
   *
   * Client, 4 October 2026, looking at a STAGE group whose two siblings both
   * had one: *"Is it good if we put an 'All' too under the STAGE filter?"*
   * It is, and the gap was never a missing option — it was that the stages
   * are two endpoints and three filtering strategies, so one query cannot
   * ask for them together. `loadEveryStage` asks each in parallel and merges
   * instead, which is the piece of work the note on the filter sidebar said
   * was still to do.
   *
   * First, because it is the widest answer and the one an officer who does
   * not yet know the stages apart should meet first. Not the DEFAULT though:
   * a queue that opens on every stage at once opens on a list nobody is
   * being asked to act on, and For Approval is the work that is actually
   * waiting.
   */
  { value: 'all', label: 'All stages' },
  { value: 'approval', label: 'For Approval' },
  { value: 'payment', label: 'Pending Payment' },
  /*
   * No "Approved" stage. BPLO had one — the paid filings out with the
   * other offices — until 5 October 2026, when the client saw six
   * Approved cards on Manage Applications: *"All APPROVED SHOULD NOT BE
   * HERE."* A paid filing is BPLO's finished work, not its queue; what
   * the other offices still owe it is their queue. Records lists them.
   */
  { value: 'inspection', label: 'For Inspection' },
  /*
   * "With BPLO" since 3 October 2026, matching the chip and the API
   * label — see `ApplicationStatus::ForFinalApproval`. A filter naming a
   * stage by one word while every row it returns carries another is a
   * filter an officer has to learn rather than read.
   */
  { value: 'final', label: 'With BPLO' },
]

/**
 * What KIND of filing this is (item 97) — the third narrowing on this screen.
 *
 * A genuinely different question from the two pill rows above it, which is why
 * it is a third row rather than more tabs or a second `SortFilter` menu. The
 * tabs ask where the filing is, the holder pills ask whose it is, and this asks
 * what it is; all three cross, and "my assigned renewals awaiting approval" is
 * one officer's working list rather than three separate ones. `SortFilter`
 * carries exactly one `filter` menu and that one is already spent on the tab's
 * statuses, so pills are also the only control here that does not mean altering
 * a shared component.
 *
 * "All filings" rather than plain "All", because the holder row directly above
 * already offers an "All" and two unlabelled pill rows each opening with the
 * same word is two controls the officer cannot tell apart at a glance.
 *
 * Kept when the tab changes, unlike the status filter. A status belongs to the
 * tab it was chosen in — For Approval is not one of the inspection tab's
 * statuses — but a renewal is a renewal in every tab, so carrying it across is
 * what the officer means by having set it.
 */
const TYPE_PILLS: { value: '' | ApplicationType; label: string }[] = [
  { value: '', label: 'All filings' },
  { value: 'new', label: 'New' },
  { value: 'renewal', label: 'Renewal' },
  { value: 'amendment', label: 'Amendment' },
]

/**
 * Amendment is BPLO's and the super admin's.
 *
 * The client's instruction, 17 September 2026: *"add an Amendment filter too
 * for the BPLO side ONLY."* It is also the honest split — an amendment
 * changes what is on the register for a permit already issued, which is
 * BPLO's business, and offering the pill to a sanitary officer would be a
 * narrowing that can only ever empty their queue, for the same reason
 * Pending Payment is hidden from them.
 */
const BPLO_ONLY_TYPES: string[] = ['amendment']

/** The same three, as a plural noun, for the sentences that count what is on screen. */
const TYPE_PLURAL: Record<ApplicationType, string> = {
  new: 'new applications',
  renewal: 'renewals',
  amendment: 'amendments',
  annual_inspection: 'annual inspections',
}


/**
 * Before the money lands, and it is no longer an unrouted filing.
 *
 * The stage the client kept reporting as missing: "unpaid applications are still
 * not reflected in the tracking of applications". The old reason was structural
 * — routing happened on payment, so an unpaid filing had no assignment and no
 * filter on the assignment feed could surface one.
 *
 * That is only half true now. `WorkflowService::submit()` routes to BPLO
 * immediately, so a filing awaiting payment DOES have an assignment: BPLO's,
 * already `completed`, because BPLO approving the form is what raised the bill.
 * The tab still reads `/applications` rather than the assignment feed, for a
 * better reason than before — this stage is waiting on the APPLICANT, not on an
 * office, and there is no office whose queue it belongs in.
 *
 * `submitted` used to ride along here for stuck filings. That status no longer
 * exists; `for_approval` is a real stage with its own tab and does not belong to
 * this one.
 */
const PAYMENT_STATUSES = ['pending_payment'] as const

/**
 * Waiting on this office to READ something.
 *
 * Three filing statuses, because two different offices are answered by this one
 * tab and they are busy at different points:
 *
 *  - `for_approval` / `returned` — BPLO, reading the main form. Its assignment
 *    is `pending` from submission and stays open until it approves.
 *  - a paid, undecided `approved` — one of the five other offices, reading the
 *    clearance the applicant has just applied for. `startClearance()` routes to
 *    that office at that moment, so its assignment opens then and not before.
 *
 * The assignment filter is what keeps those from bleeding into each other, and
 * it does the whole job here: BPLO's assignment is `completed` by
 * `approveMainForm()`, so BPLO drops out of this tab the instant it approves,
 * and each other office drops out as `approveClearance()` completes its own.
 * Nothing needs the clearance status — an office holding an open assignment owes
 * a reading, whichever office it is.
 *
 * `draft` belongs out: an unfiled draft is not an officer's work. Terminal
 * statuses belong out for the reason INSPECTION_STATUSES gives below.
 *
 * ── One row here can have nothing to read, and only on old filings ────────
 *
 * A row whose permit reads "Not Started" is a filing migrated from the previous
 * model, where payment routed all six offices at once. Its assignment is open
 * and the applicant has not started that permit, so the office is holding
 * something with no form behind it yet.
 *
 * No new filing can produce it: `startClearance()` routes the office and moves
 * the permit to `for_approval` in one transaction, so the assignment and the
 * paperwork arrive together. It is left visible rather than filtered out because
 * the row states its own permit's status — an officer reads "Not Started" and
 * knows why there is nothing to do — whereas hiding it would strand a real
 * assignment in no tab at all, which is the failure this screen was rebuilt to
 * end. Filtering it away would also need `clearance_status` on this tab, and
 * that would drop BPLO: its Business Permit pivot is `not_started` for exactly
 * as long as BPLO's own first review is open.
 */
/*
 * `approved` was `awaiting_other_permits` until 4 October 2026, when the
 * client had that status removed. A paid filing stands at `approved` while
 * its other permits come in, so this tab asks for it and the request pairs it
 * with `application_decided=0` — see `decidedFilter` below, without which the
 * word would also match every filing the city has ever finished with.
 */
const APPROVAL_STATUSES = ['for_approval', 'returned', 'approved'] as const

/**
 * This office's permit is out for a site visit.
 *
 * ── Why this tab stopped being a filing status ────────────────────────────
 *
 * It filtered on `for_inspection`, which used to be a status of the APPLICATION
 * and is not one any more. It could not be: five permits are inspected
 * independently, so one filing can have a fire inspection booked, a sanitary
 * inspection passed and a zoning clearance not yet applied for, all at once. A
 * single column cannot hold that, and the column that tried was deleted.
 *
 * So this tab asks the second machine instead — `clearance_status`, which the
 * assignment feed now takes, matched against the reader's OWN office. Every
 * filing here is a paid, undecided `approved`; what varies is whose permit is where,
 * and that is exactly what the filter answers.
 *
 * No assignment-status filter, and that is the important part rather than an
 * omission. `approveClearance()` marks the assignment `completed` at the moment
 * it moves the permit to `for_inspection` — accepting the paperwork and
 * conducting the visit are one office's two acts and only the first closes the
 * assignment — so filtering on an OPEN assignment here would empty the tab of
 * precisely the rows it exists to show.
 *
 * BPLO never appears, and needs no special case: its Business Permit pivot goes
 * `not_started` → `for_approval` → `approved` and is never `for_inspection`.
 *
 * `approved` and `issued` were on this list once and are gone. The reasoning had
 * been that an inspector wants the approved filings still in view — but this is
 * a QUEUE, and a decided filing is nobody's outstanding work. The client: "Those
 * who are already done with the whole application process (accepted and all) is
 * still displayed in the For inspection tab of the Track page of all admins."
 * The register holds over 1,400 approved filings against a handful in flight, so
 * left here the tab converges on a list of finished work with the live cases
 * buried in it. Reaching a decided filing is a different question and already
 * has answers: search finds it by tracking ID or business name, server-side over
 * the whole queue, and the permit is on the business.
 */
/*
 * ── `for_approval` belongs here too, and its absence hid a whole filing type ─
 *
 * A clearance-only renewal never reaches the gathering stage. That stage is
 * the BUSINESS PERMIT path — paid, waiting on the five offices. A renewal of
 * one clearance sits at `for_approval` from submission until it closes, so its
 * permit could be accepted, move to `for_inspection`, and vanish: the clearance
 * filter matched and the application filter did not.
 *
 * Reported on a Sanitary renewal, 4 October 2026 — approved by CHO and then
 * "missing" from For Inspection. True of every office, because every one of
 * these filings sits at that status.
 *
 * Safe to widen, because this tab is not narrowed by application status alone.
 * `clearance_status=for_inspection` runs beside it, joined to the office's OWN
 * permit type (`whereColumn` in AssignmentController), so a row appears only
 * when this office's own clearance is out for a visit.
 *
 * It does not double up with For Approval either: that tab asks for an OPEN
 * assignment, and accepting the paperwork completes it.
 */
const INSPECTION_STATUSES = ['approved', 'for_approval'] as const

/** The clearance statuses that put a row in the For Inspection tab. */
const INSPECTION_CLEARANCE_STATUSES = 'for_inspection'

/**
 * BPLO's second act: the application is complete and wants a signature.
 *
 * `refreshReadiness()` moves a filing here the moment the last required permit
 * is approved, and moves it back out if one stops being approved. So this tab is
 * the set of applications that qualify RIGHT NOW — nothing in it is waiting on
 * anybody but BPLO.
 *
 * It reads the assignment feed rather than `/applications`, unlike Pending
 * Payment, and the difference is that a row here has to be OPENABLE. BPLO has to
 * press Approve, and the review sheet is addressed by assignment id — so a feed
 * that cannot supply one would render a tab of rows that do not click.
 *
 * No assignment-status filter, for a reason worth stating plainly because it
 * looks like an oversight: BPLO's assignment is `completed` here, closed by
 * `approveMainForm()` at the other end of the process, and nothing reopens it.
 * Its final approval is work with no open work item behind it. Filtering on an
 * open assignment would empty this tab permanently.
 *
 * ── Why a paid-but-unfinished filing is here too ───────────────────────────
 *
 * A paid filing lands on `approved` and stays there, undecided, while the
 * clearance offices work and while any Other Requirement is open. BPLO's own
 * part is finished at that point, so the filing appeared in NO tab BPLO could
 * see: it left For Approval when BPLO approved the form, it is not Pending
 * Payment, and it had not yet qualified for Final Approval. BPLO lost sight of
 * every paid filing until the moment it was ready to sign — which is the one
 * stretch where somebody needs to notice a filing that has stopped moving.
 *
 * So the tab is "filings that have paid and are heading for my signature",
 * which is what the client describes: after payment it goes to Final Approval,
 * and everything else has to be complete before it can be signed. The two are
 * told apart on the row and on the sheet — `for_final_approval` can be
 * approved, an undecided `approved` says what it is still waiting for — and
 * the API refuses the early approval either way.
 */
const FINAL_STATUSES = ['for_final_approval'] as const

const TAB_STATUSES: Record<Tab, readonly ApplicationStatus[]> = {
  /*
   * Empty, and the one entry here that is not sent to the server. `all`
   * fetches each stage under its OWN filters and merges the results, so
   * there is no single status list behind it. What the Filter dropdown
   * offers on this stage is built from the seat's other tabs — see
   * `tabStatuses`.
   */
  all: [],
  approval: APPROVAL_STATUSES,
  payment: PAYMENT_STATUSES,
  inspection: INSPECTION_STATUSES,
  final: FINAL_STATUSES,
}

/**
 * One tab's caption, for the seat reading it. See `officeLabel` on TABS.
 *
 * Reads TABS rather than holding a second copy of the words. The duplicate
 * it replaces was a `Record<Tab, string>` that had to be edited in step with
 * the array above — and the Filter dropdown's "All in …" entry is built from
 * it, so a drift would have shown an officer one caption on the pill and a
 * different one inside the control that narrows it.
 */
function tabLabel(tab: Tab, ownPermit: boolean): string {
  const entry = TABS.find((t) => t.value === tab)

  return (ownPermit ? entry?.officeLabel : undefined) ?? entry?.label ?? tab
}

/**
 * What a status MEANS inside the tab it is being offered in.
 *
 * The Filter dropdown lists the tab's own statuses, and `applicationStatusMeta`
 * labels each one the same way everywhere because it describes the FILING and
 * knows nothing about which office is reading. Two of them need saying
 * differently from this seat.
 *
 * Both are `approved`. To an applicant that word means their Business Permit is
 * out and the rest are being worked; an office reading its own queue is one of
 * the workers, and the row is there because the work is theirs. The bare label
 * would read as an explanation of why the row is NOT actionable, which is the
 * opposite of true — and worse here than it was when this status was called
 * `awaiting_other_permits`, because "Approved" alone invites an officer to
 * think the filing is finished.
 *
 * Deliberately only where the two readings diverge. Everywhere else the shared
 * filing label is right, and renaming a status that was already unambiguous
 * would move a control out from under the tests that press it by name.
 */
const STATUS_IN_TAB: Record<Tab, Partial<Record<ApplicationStatus, string>>> = {
  /*
   * Nothing is relabelled across every stage at once. The two readings below
   * are each true of ONE stage — "waiting on your review" and "site visit
   * outstanding" are different answers to the same status — so naming
   * either here would be right for half the list and wrong for the other.
   */
  all: {},
  approval: {
    approved: 'Your permit · waiting on your review',
  },
  payment: {},
  inspection: {
    approved: 'Your permit · site visit outstanding',
  },
  final: {},
}

/**
 * This office's own assignment states that still want a decision (item 111).
 *
 * "After approving an application it still shows approval." The application's
 * status is not this office's status: a filing is routed to every office that
 * issues one of its permits, and it stays in flight until all of them have
 * signed off. So an office that approved its part this morning was still shown
 * the row under For Approval, because the filing really was still in progress —
 * by somebody else.
 *
 * Filtering on the assignment instead answers the question the tab is actually
 * asking, which is "what is waiting on ME". `completed` is the one state left
 * out. `returned` stays in: the office sent it back and the filing comes to it
 * again when the applicant answers, so it is still that office's open work.
 *
 * Used by For Approval alone now. The other three tabs each say in their own
 * note why an assignment filter would be wrong for them, and the short version
 * is the same in all three: an assignment closes before the office's work does.
 */
const OPEN_ASSIGNMENT_STATUSES = 'pending,in_progress,returned'

/**
 * Which statuses still owe money, for the chip on the right of every row.
 *
 * Written out rather than aliased to PAYMENT_STATUSES, which is what it used to
 * be. Those two lists answered the same question while payment was the first
 * thing that happened; they stopped agreeing when BPLO's approval moved in front
 * of it. A `for_approval` filing is unpaid and would have shown a green "Paid"
 * chip, on the very tab that exists to hold it.
 */
const UNPAID_STATUSES: readonly string[] = [
  'draft',
  'for_approval',
  'returned',
  'pending_payment',
]

/**
 * Who may open the Pending Payment tab at all.
 *
 * Not a convenience: it is `App\Support\ApplicationVisibility` restated where the
 * user can see it. An office reviewer's boundary is the assignment row —
 * `orWhereHas('assignments', department_id = mine)` — and an unpaid filing has
 * none, so `/applications?status=pending_payment` answers a sanitary officer with
 * an empty page no matter how many are outstanding. That is the boundary failing
 * closed and it is the correct answer: until the fees are settled the filing has
 * not been routed to any office, so there is no office whose remit it is in. It
 * would be wrong to widen it by reading the requested permit types instead —
 * that would show every office a filing it has not been given, which is the
 * data-leak item 56 and item 111 closed.
 *
 * What is left is who owns the stage when nobody owns the filing, and that is
 * BPLO and the super admin: BPLO issues the Tax Order of Payment and coordinates
 * every other office's clearance, and it is the one office role seeded with
 * `application.view_any_office` (RbacSeeder). They are also exactly who the
 * client means by "the admin side".
 *
 * The tab is hidden rather than shown empty because an empty queue is a claim.
 * "Nothing is pending payment" is not something this screen can truthfully tell
 * a sanitary officer while eight filings sit unpaid.
 */
const ANY_OFFICE = 'application.view_any_office'

/**
 * How many rows to put on the page at once.
 *
 * The feed behind this screen is every assignment the office has ever held —
 * 1,649 for BPLO and 4,620 for an admin who sees all of them. It used to be
 * fetched whole and rendered whole, which is the same 2.2 MB that took the
 * browser down on Inspections; the "For Inspection" tab is almost entirely
 * completed work, so it is the larger of the two.
 */
const PAGE_SIZE = 25

/*
 * ── Where sort, filter and search run on this screen ───────────────────────
 *
 * Not the same answer for all three, and — since Pending Payment arrived — not
 * the same answer for all three tabs either, because they are not reading the
 * same endpoint. Filtering a page in the browser is precisely the bug the tab
 * split already had (see the class comment on QueuePage).
 *
 *  - Filter (status) → server, on every tab. Both endpoints take a status list,
 *    so narrowing a tab to one status is a query change and the totals stay
 *    exact.
 *  - Filter (filing type) → server on Pending Payment, browser on the other
 *    three, and the split is the endpoints' and not a preference. `/applications`
 *    takes `type` (ApplicationController::index validates it and applies
 *    `where('application_type', …)`), so the Pending Payment tab sends it and
 *    `meta.total` keeps counting the rows beside it. `/assignments` takes
 *    nothing of the kind — `AssignmentController::index` validates exactly
 *    `status`, `application_status`, `clearance_status`, `q`, `oic`, `per_page`
 *    and `page`, and an unlisted parameter is ignored rather than refused, which
 *    would be a narrowing that silently did not happen. So those three tabs
 *    match `item.type` over the rows in hand, exactly as the sort below does,
 *    and the status line says "of the N loaded" whenever they are the ones
 *    doing it. The fix for that half is a `type` filter on the assignment feed,
 *    at which point this bullet collapses into the one above it.
 *    NOTE the key is `type`, not `application_type`: on `/applications` the
 *    latter is the request BODY's field on create, and the query parameter that
 *    narrows the list is `type`.
 *  - Search → server, on every tab. This note used to read "server on Pending
 *    Payment, browser on the other two", because `/applications` took `q` and
 *    `/assignments` took nothing of the kind. It takes one now, over the same
 *    two columns (tracking ID and business name, two LIKEs in SQL) and applied
 *    inside the department scoping, so all three tabs search the whole queue
 *    rather than the rows that happen to be loaded. See `searchesOnServer`.
 *  - Sort → browser, EXCEPT for the one order the tab's endpoint already
 *    returns. Neither takes an ordering parameter, but each has a fixed order
 *    and they no longer agree: `/assignments` orders `assigned_at is null`,
 *    then `assigned_at` ASC, then `id` — oldest routing first, un-routed last
 *    (issue #91) — and `/applications` orders `created_at` DESC then `id` DESC.
 *    So the free sort is "Waiting longest" on the three assignment tabs and
 *    "Newest first" on Pending Payment; see `serverSort`, which is what decides
 *    whether a sort costs a deep page or nothing at all.
 *
 * Sort and the filing type are what is left in the browser, and wherever the
 * browser is doing the work the page asks for the API's ceiling instead of a
 * screenful, so it usually covers the whole queue in one request: an office's
 * "For Approval" tab is tens of rows, not thousands. `maxPerPage` is 200
 * (PaginatesLists) and asking for more is clamped, not obeyed. Where the SERVER
 * is doing the work no deep page is needed, and the status line says "Showing 3
 * of 3" rather than "3 of the 200 loaded" because for once that is the whole
 * truth.
 */
const DEEP_PAGE_SIZE = 200

/**
 * How long to wait before a keystroke becomes a request.
 *
 * Only the server-searched tab has this problem, and it is a real one: without
 * it "roberto" is eight authenticated queries against the register, seven of
 * which are answers nobody will read. Long enough to swallow typing, short
 * enough that the list has moved before a hand leaves the keyboard.
 */
const SEARCH_DEBOUNCE_MS = 250

type SortKey = 'newest' | 'waiting' | 'business'

/**
 * "Waiting longest" moved to the head of the list because it is now the order
 * the screen opens in (DEFAULT_SORT), and a menu whose first entry is not the
 * one in force reads as though the screen is sorted some fourth way.
 *
 * Its label is not marked "(default)". `SortFilterMenuPanel` already renders the
 * option in force as `aria-selected` and tinted, so the word would be a second
 * claim about the same thing — and the label is quoted verbatim in the status
 * line below ("Showing 12 of 12, waiting longest."), where a parenthesis about
 * defaults is noise in the middle of a sentence.
 *
 * "Waiting longest" and not "Oldest first", which is the client's phrasing: an
 * officer sorting a queue is asking whose case has been outstanding longest, and
 * the oldest FILING and the longest-waiting one are the same row here only
 * because the clock on the row is the routing date.
 */
const SORTS: SortFilterOption[] = [
  { value: 'waiting', label: 'Waiting longest' },
  { value: 'newest', label: 'Newest first' },
  { value: 'business', label: 'Business name (A–Z)' },
]

/**
 * The oldest filing is the top row (issue #91). DO NOT flip this back.
 *
 * Client's words: "The OLDEST application should appear at the top, not the
 * latest." It reads as a preference and it is not one — it is RA 11032, the Ease
 * of Doing Business Act, which puts a statutory processing clock on every filing
 * (3 / 7 / 20 working days by tier; `App\Support\Ra11032` holds the counts and
 * `deadline_at` is computed from them). The filing nearest to breaching that
 * clock is always the one that has waited longest, so newest-first ordered the
 * queue by the one fact the deadline does not care about — and in the direction
 * that hides the breach. An office taking in more than it clears pushes its
 * oldest case further down every time somebody files, which makes the row most
 * at risk the row least likely to be seen. Sorting a statutory queue by arrival
 * is a service-standard failure, not a display choice.
 *
 * It is also now the order `/assignments` returns (oldest `assigned_at` first,
 * un-routed last, `id` breaking ties), so on three of the four tabs this default
 * costs nothing: the server already sorted it, `serverSort` says so, and the
 * page keeps its 25-row first request. Defaulting to `newest` against that feed
 * was actively wrong rather than merely unhelpful — it fetched the 25 OLDEST
 * rows and re-sorted those newest-first, so the top row was "the newest of the
 * oldest 25", which is not a queue order anybody asked for.
 */
const DEFAULT_SORT: SortKey = 'waiting'

/**
 * One row of the queue, whichever feed it came from.
 *
 * The two feeds answer different shapes — an assignment carries the office and
 * its own clock, an application does not have one yet — and every screen
 * behaviour below (paging, merging, sorting, the status line) is written once
 * against this rather than twice against the union. Normalising at the fetch is
 * what keeps a third tab from being a second copy of the page.
 */
interface QueueItem {
  /**
   * React key, and the identity the page merges on. Prefixed per feed because
   * an assignment id and an application id are both small integers and they
   * collide — an unprefixed key would silently drop rows the moment the two
   * feeds ever appeared in one list.
   */
  key: string
  /**
   * The filing itself, on every row regardless of which feed it came from.
   * `assignmentId` addresses the office's own review of it; this is what
   * "Mark as paid" needs, since it settles the filing's bill rather than any
   * office's review.
   */
  applicationId: number
  /**
   * The review sheet, or null when there is nothing to open. A filing that has
   * not been paid has not been routed to the clearance offices, and BPLO's own
   * review of it is finished, so a Pending Payment row opens nothing.
   */
  href: string | null
  trackingId: string
  /*
   * The Business Account No., which is what a row shows under the business
   * name. Client, 20 October 2026, picker: "1. Business Account No. only" —
   * the same number the Permits tables lead with since 5 October, one per
   * business across all its filings. The tracking ID stays for search, the
   * buttons' accessible names, and the fallback when a business has none.
   */
  ban: string | null
  /** Business name, or the tracking ID when the register row is gone. */
  name: string
  /** True when the business was removed and `name` is standing in for it. */
  nameIsFallback: boolean
  /** Routed-at for an assignment; filed-at for a filing no office holds yet. */
  at: string | null
  /** `at` in milliseconds, for the browser-side sorts. Missing sorts as brand new. */
  atMs: number
  /**
   * This office's current site visit, with the inspector's name typed on it.
   *
   * The officer in charge holds the visit as well as the review — they book
   * it and decide it — and the inspector is a name kept "just for the record"
   * (client, 5 October 2026). Null where this office has no visit on the
   * filing, including a permit whose visit is due but unbooked.
   */
  inspection: Assignment['inspection']
  /**
   * Has the city finished with this filing? Carried because the row badge
   * needs it: `approved` is "Completed" as a status and "Approved" on one
   * still gathering its other permits, and the status alone stopped telling
   * them apart on 4 October 2026. See `Application::isDecided()`.
   */
  decided?: boolean
  unpaid: boolean
  /**
   * The filing's own status, which `unpaid` was being computed FROM and
   * throwing away.
   *
   * The chip on the right of the row read Unpaid / Paid, and the client
   * asked on 16 September 2026 whether it was worth the space. Nearly not:
   * the For Approval tab holds `for_approval`, `returned` AND
   * `awaiting_other_permits`, so it varies by exactly one of three rows —
   * and payment is implied by the status anyway, since everything past
   * `pending_payment` has been paid.
   *
   * The status says more in the same space. It separates a filing waiting on
   * BPLO from one sent BACK to the applicant, which is the distinction that
   * changes whether the officer is waiting or the applicant is, and those two
   * sat in this tab wearing one identical orange "Unpaid".
   *
   * `unpaid` is kept beside it. Nothing draws it now, but the Pending
   * Payment row still reads it to decide whether a row can be opened at all.
   */
  status: ApplicationStatus
  /**
   * New / renewal / amendment, for the filing-type pills (item 97).
   *
   * Carried on the row rather than re-fetched because three of the four tabs
   * match it here: `/assignments` has no `type` parameter, and
   * `AssignmentResource` has sent `application.application_type` all along —
   * `AssignmentController::index` names the column in its eager `select`, so it
   * is on the wire on every tab and costs this page nothing.
   */
  type: ApplicationType
  /**
   * This office's own permit on the filing, when the row came from an
   * assignment. Null on the Pending Payment tab, whose rows are applications and
   * belong to no office yet.
   *
   * The row prints this rather than the filing's status, because they answer
   * different questions and only one of them is the officer's. Five offices
   * share `awaiting_other_permits`, and printing it would tell all five the same
   * thing while each is at a different point.
   */
  clearance: Assignment['clearance']
  /**
   * The assignment id: the row's own on the assignment feed, BPLO's on a
   * Pending Payment row (see `fromApplication`). Claiming addresses the
   * assignment, not the filing: one filing is several offices' work and each
   * office holds its own row.
   */
  assignmentId: number | null
  /** Who holds this case, or null when nobody has taken it (client §2). */
  officer: { id: number; name: string } | null
  /** May this reader take it, and may they work it? Both come from the server. */
  canClaim: boolean
  canAct: boolean
  /** Does this reader hold it? What "My assigned" means, on one row. */
  mine: boolean
  /**
   * The filing's RA 11032 deadline, for the Due column. Null when the filing
   * has none yet or the payload predates the field.
   */
  deadline: string | null
  /**
   * The owner as the application form names them, printed small under the
   * business name; the account that filed when the form names nobody.
   */
  owner: string | null
  /**
   * What the business does and where, from the form (3 November 2026: "only
   * the most important ones according to the application form"): its first
   * line of business, how many more, and its barangay.
   */
  line: string | null
  moreLines: number
  barangay: string | null
  /**
   * The owner's counter receipt waiting on BPLO, null when none is (Ken, 3
   * November 2026). Undefined where the server sent nothing — every
   * assignment row, and any reader but BPLO and the super admin — so the
   * card says nothing about a receipt rather than claim one is missing.
   */
  pendingProof?: { id: number; or_number: string | null } | null
}

/** The row's facts from the form, shared by both feeds. */
function formFacts(
  business: { queue_facts?: QueueSummary } | null | undefined,
  filer: string | null | undefined,
): Pick<QueueItem, 'owner' | 'line' | 'moreLines' | 'barangay'> {
  const facts = business?.queue_facts
  return {
    owner: facts?.owner ?? filer ?? null,
    line: facts?.line ?? null,
    moreLines: facts?.more_lines ?? 0,
    barangay: facts?.barangay ?? null,
  }
}

/** "Sari-sari store +1 · Tonsuya", or null when the form gave neither. */
function whatWhere(item: QueueItem): string | null {
  const what = item.line ? `${item.line}${item.moreLines > 0 ? ` +${item.moreLines}` : ''}` : null
  return [what, item.barangay].filter(Boolean).join(' · ') || null
}

/**
 * What one page of either feed looks like once it has been normalised.
 *
 * `meta` carries the only total this screen quotes. It used to carry a second
 * one — `meta.application_status_counts`, lifted out into a `counts` field here
 * — and see the note on `total` in QueuePage for why nothing reads it any more.
 */
interface QueueFeed {
  items: QueueItem[]
  meta: PageMeta
}

/**
 * The business behind a filing, when there still is one.
 *
 * A business can be removed from the register after its filings are decided —
 * 375 of the 4,620 assignments on this system point at one that is gone, and the
 * API sends `business: null` for every one of them. The row still has to render:
 * the filing happened, and an officer looking for it should find it rather than
 * meet a blank page. (Both `Assignment['application']['business']` and
 * `ApplicationListItem['business']` were typed non-nullable once, which is why
 * nothing caught this — see the report.)
 */
function nameOf(business: { name: string } | null | undefined, trackingId: string) {
  const name = business?.name
  return { name: name ?? trackingId, nameIsFallback: !name }
}

function fromAssignment(item: Assignment): QueueItem {
  const app = item.application
  return {
    key: `assignment:${item.id}`,
    applicationId: app.id,
    href: `/staff/queue/${item.id}`,
    trackingId: app.tracking_id,
    ban: app.business?.ban ?? null,
    ...nameOf(app.business, app.tracking_id),
    at: item.assigned_at,
    atMs: item.assigned_at ? new Date(item.assigned_at).getTime() : 0,
    unpaid: UNPAID_STATUSES.includes(app.status),
    status: app.status,
    decided: app.decided,
    inspection: item.inspection,
    type: app.application_type,
    clearance: item.clearance,
    assignmentId: item.id,
    officer: item.officer,
    /*
     * Read from the payload, never worked out here. The server decides who may
     * take and who may act (AssignmentResource::canClaim/canAct), and an older
     * payload without the flags means "do not offer the button" rather than
     * "offer it and find out" — a button the server then refuses is worse than
     * no button.
     */
    canClaim: item.can_claim === true,
    canAct: item.can_act === true,
    /*
     * Held by THIS reader. `can_act` is true on an unheld case too — acting on
     * one claims it — so it cannot answer "is this mine", and the give-back
     * control must not appear on a case nobody holds.
     */
    mine: item.officer !== null && item.can_act === true,
    deadline: app.deadline_at ?? null,
    ...formFacts(app.business, app.applicant?.name),
  }
}

function fromApplication(app: ApplicationListItem): QueueItem {
  /*
   * Who holds the filing at BPLO.
   *
   * A filing at Pending Payment HAS an assignment — BPLO's, completed when it
   * approved the form — and since the thesis panel's revisions it matters:
   * only the officer holding it may mark the bill paid (matrix item 1), and an
   * unheld filing is taken with Assign to Me first. So the row carries it, as
   * the list sends it to BPLO, and draws the same holder strip as every other
   * row. Read from the payload, never worked out here; see `fromAssignment`.
   * The row still does not open: there is no review left to read.
   */
  const bplo = app.bplo_assignment ?? null
  return {
    key: `application:${app.id}`,
    applicationId: app.id,
    href: null,
    assignmentId: bplo?.id ?? null,
    officer: bplo?.officer ?? null,
    canClaim: bplo?.can_claim === true,
    canAct: bplo?.can_act === true,
    mine: bplo !== null && bplo.officer !== null && bplo.can_act === true,
    pendingProof: app.pending_proof,
    trackingId: app.tracking_id,
    ban: app.business?.ban ?? null,
    ...nameOf(app.business, app.tracking_id),
    /*
     * Filed-at, not routed-at, and the row says so. `submitted_at` is the only
     * clock an unpaid filing has, and it is the one the officer wants: it is how
     * long the applicant has been sitting on an unsettled Tax Order of Payment.
     */
    at: app.submitted_at,
    atMs: app.submitted_at ? new Date(app.submitted_at).getTime() : 0,
    unpaid: UNPAID_STATUSES.includes(app.status),
    status: app.status,
    decided: app.decided,
    // An unpaid filing has not been routed to the clearance offices, so no
    // visit has been booked against it.
    inspection: null,
    /*
     * Set even though this tab narrows by type on the server, so that one row
     * shape means one thing on every tab. A field that is only populated where
     * it happens to be read is the kind that goes missing the first time
     * something else reads it.
     */
    type: app.application_type,
    // No clearance office has this filing yet, so there is no "your permit" to report.
    clearance: null,
    deadline: app.deadline_at,
    ...formFacts(app.business, app.applicant?.name),
  }
}

/**
 * One page of whichever feed the tab in hand is built on.
 *
 * The tab decides the endpoint, not a flag on one endpoint, because the two
 * questions genuinely have different answers: "which of my office's assignments
 * is open" cannot be asked about a filing that has none.
 */
/**
 * Every stage the seat can see, as one list.
 *
 * ── Why this is a merge and not a query ──────────────────────────────────
 *
 * The stages do not share a filter. For Approval wants an OPEN assignment;
 * For Inspection wants a clearance at its site visit, on an assignment the
 * office has already closed. Asking for both in one request ANDs them and
 * returns nothing, and the union of the two filtered sets is NOT the
 * unfiltered set — dropping both filters would sweep in clearances that are
 * finished and belong to neither stage. BPLO's Pending Payment is further
 * off still: a different endpoint, over applications rather than
 * assignments.
 *
 * So each stage is asked under its own rules and the answers are merged
 * here. The stage definitions stay in one place — the same constants the
 * single-stage path uses — rather than being restated server-side where the
 * two copies could drift.
 *
 * ── The count stays honest ───────────────────────────────────────────────
 *
 * `total` is the sum of each feed's own `meta.total`, less any duplicate
 * actually seen.
 *
 * The stages do not overlap, but NOT for the reason their status lists
 * suggest — For Approval and For Inspection share `approved` and
 * `for_approval`, and are told apart by the assignment and the clearance
 * instead. What separates them is that `approveClearance()` completes the
 * office's assignment in the same act that sends the permit to its site
 * visit, so a row at For Inspection can never satisfy For Approval's
 * open-assignment filter. Pending Payment cannot collide at all: its rows
 * are applications and carry an `application:` key where the rest carry
 * `assignment:`.
 *
 * That is an argument about today's code, though, and a count on screen
 * should not rest on one. The merge counts the duplicates it removes and
 * takes them off the total, so the day a clearance can sit at inspection
 * with its assignment still open, the figure is right without anybody
 * remembering this note.
 *
 * That mattered: "Showing N of M" lying about a merged list is exactly what
 * the note on the filter sidebar said had to be solved before this could
 * ship.
 */
async function loadEveryStage(
  args: Parameters<typeof loadPage>[0],
  stages: readonly Tab[],
): Promise<QueueFeed> {
  /*
   * Enough of each stage to fill the window being shown. The slice below is
   * taken from the MERGED order, so page 3 of the merge can in the worst
   * case be three pages of a single stage.
   */
  const window = Math.min(args.page * PAGE_SIZE, DEEP_PAGE_SIZE)

  const feeds = await Promise.all(
    stages.map((stage) => {
      /*
       * Pending Payment drops out entirely when the officer is narrowing by
       * who holds the case. Its rows carry BPLO's holder since the thesis
       * panel's revisions, but `/applications` cannot narrow by it, and
       * narrowing one fetched page in the browser is the miscount this
       * screen's class comment warns against.
       */
      if (stage === 'payment' && args.oic) return null

      return loadPage({
        ...args,
        tab: stage,
        statuses: TAB_STATUSES[stage].join(','),
        assignmentStatuses: stage === 'approval' ? OPEN_ASSIGNMENT_STATUSES : undefined,
        clearanceStatuses: stage === 'inspection' ? INSPECTION_CLEARANCE_STATUSES : undefined,
        // Filing type is matched in the browser across the merged list, so
        // the one stage that COULD narrow it server-side must not — it would
        // be the only stage whose `meta.total` had the type applied.
        type: '',
        oic: stage === 'payment' ? undefined : args.oic,
        page: 1,
        perPage: window,
      })
    }),
  )

  const got = feeds.filter((f): f is QueueFeed => f !== null)
  const seen = new Set<string>()
  let duplicates = 0
  const merged = got
    .flatMap((f) => f.items)
    .filter((row) => {
      if (seen.has(row.key)) {
        duplicates++

        return false
      }
      seen.add(row.key)

      return true
    })
    /*
     * Waiting longest first, which is what every assignment feed already
     * returns and therefore the order that needs no explaining when the
     * stages are mixed. A row with no timestamp sorts last rather than
     * first: `atMs` is 0 when it is missing, and ascending would pin it to
     * the top of the queue for good — the same trap the server's
     * `assigned_at is null` ordering exists to avoid.
     */
    .sort((a, b) => (a.atMs || Infinity) - (b.atMs || Infinity))

  const total = Math.max(0, got.reduce((n, f) => n + f.meta.total, 0) - duplicates)
  const from = (args.page - 1) * PAGE_SIZE

  return {
    items: merged.slice(from, from + PAGE_SIZE),
    meta: {
      current_page: args.page,
      last_page: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      per_page: PAGE_SIZE,
      total,
    },
  }
}

async function loadPage(args: {
  tab: Tab
  statuses: string
  assignmentStatuses?: string
  /** This office's own permit's state. For Inspection only; see that tab's note. */
  clearanceStatuses?: string
  /** Server-side search term. '' means no search. */
  query: string
  /**
   * Server-side filing type. '' means every type — and it is ALWAYS '' on the
   * three assignment tabs, whose endpoint has no such parameter; see the note on
   * `typeOnServer`. `ApplicationFilters` spells this `type`, not
   * `application_type`.
   */
  type: string
  /** Who holds the case. undefined = all, which is the default tab. */
  oic?: 'unassigned' | 'mine' | 'others'
  page: number
  perPage: number
}): Promise<QueueFeed> {
  if (args.tab === 'payment') {
    const res = await applications.page({
      status: args.statuses,
      ...(args.query ? { q: args.query } : {}),
      ...(args.type ? { type: args.type } : {}),
      page: args.page,
      per_page: args.perPage,
    })

    return { items: res.data.map(fromApplication), meta: res.meta }
  }

  const res = await assignments.page({
    application_status: args.statuses,
    /*
     * Open filings only, on every tab this screen has.
     *
     * Not a per-tab choice: a queue is work outstanding, and none of the
     * four assignment tabs is a record of finished filings. It has to be
     * SAID since 4 October 2026, though. Three of them ask for `approved`
     * — the status a paid filing wears while its other permits come in,
     * which used to be `awaiting_other_permits` — and `approved` is also
     * where every closed filing ends up. Without this the register's
     * ~1,400 finished filings would land in three of the four tabs.
     */
    application_decided: 0,
    ...(args.assignmentStatuses ? { status: args.assignmentStatuses } : {}),
    ...(args.clearanceStatuses ? { clearance_status: args.clearanceStatuses } : {}),
    ...(args.query ? { q: args.query } : {}),
    ...(args.oic ? { oic: args.oic } : {}),
    page: args.page,
    per_page: args.perPage,
  })

  return { items: res.data.map(fromAssignment), meta: res.meta }
}

/**
 * Is the browser being asked to do work the current page of rows cannot answer?
 *
 * `serverSort` is a parameter rather than the literal 'newest' it used to be:
 * the free ordering is whatever the tab's own endpoint already returns, and
 * since issue #91 the two endpoints behind this screen return different ones.
 * Hard-coding 'newest' here would have said a Pending Payment sort was free on
 * the assignment tabs, where it is the one that costs a 200-row page.
 */
function isDeep(query: string, sort: SortKey, serverSort: SortKey): boolean {
  return query.trim() !== '' || sort !== serverSort
}

/**
 * What an officer types into the queue search, matched in the browser.
 *
 * Tracking ID and business name — the two things on the row, and the two the
 * assignment feed carries. There is no applicant-given title in
 * `AssignmentResource.application`, so unlike the applicant's Track page this
 * one cannot search on it. `/applications?q=` searches the same two columns, so
 * the server-searched tab and the browser-searched ones agree on what a search
 * covers even though they disagree on where it runs.
 */
function matchesSearch(item: QueueItem, needle: string): boolean {
  if (!needle) return true
  return `${item.trackingId} ${item.ban ?? ''} ${item.nameIsFallback ? '' : item.name} ${item.owner ?? ''} ${item.line ?? ''} ${item.barangay ?? ''}`
    .toLowerCase()
    .includes(needle)
}

/**
 * How a filing type reads on a row.
 *
 * Its own table rather than `TYPE_PLURAL` reused: that one exists for the
 * empty state's sentence ("No renewals are at this stage") and is plural
 * and lower case for that reason. A chip wants the singular.
 */
/*
 * A colour per kind of filing, so New, Renewal and Amendment tell apart at a
 * glance (client, 20 October 2026: "make it more apparent, you may put colors
 * to distinguish new, renewal, and amendment"). Rose for Amendment rather
 * than purple, which is already the For Approval badge's colour.
 */
const TYPE_TONE: Record<string, string> = {
  new: 'border-s-green bg-s-green-tint text-[#0f6b43]',
  renewal: 'border-royal/50 bg-royal-tint text-royal',
  amendment: 'border-s-rose/50 bg-s-rose-tint text-s-rose-ink',
  annual_inspection: 'border-s-orange bg-s-orange-tint text-s-orange-ink',
}

const TYPE_LABEL: Record<string, string> = {
  new: 'New',
  renewal: 'Renewal',
  amendment: 'Amendment',
  /*
   * The Occupancy Permit's yearly inspection, opened by the system on its due
   * date (client, 20 October 2026). Same row, same actions as any visit; the
   * chip is how staff tell it from a filing.
   */
  annual_inspection: 'Annual inspection',
}

/*
 * The card, as a COLUMN rather than a horizontal band.
 *
 * PHONE WIDTH ONLY since 19 October 2026, when the client asked for a table
 * (see `QueueTable`); below 640px the cards stack one to a row. The note
 * below is the history of how the card got its shape.
 *
 * It was one full-width rectangle per row: the details on the left and a 9rem
 * status stripe down the right. The client asked for three to a row [24
 * September 2026: "make it 3 boxes kada row not 1 long rectangle"], and at a
 * third of the width that stripe would have taken a third of the card for one
 * word while the business name — the thing the eye actually looks for —
 * truncated beside it.
 *
 * So the status moves to a bar across the top, where it costs a line of height
 * instead of a third of the width, and is the first thing read rather than the
 * last. It keeps its tone AND its wording, so it is still never colour alone.
 *
 * `h-full` because the three cards in a row are grid items: without it each is
 * only as tall as its own content and a row of three reads as three different
 * shapes. `flex-col` makes the holder footer sit at the bottom of every card
 * whatever the body above it holds.
 */
/*
 * The row's link (or plain box) inside the card. The CARD itself is the <li>
 * — see `QueueRow` — so the holder strip under it shares one border, one
 * radius and one shadow with it instead of being a second slab butted on.
 */
const CARD = 'flex flex-1 flex-col bg-white'

/**
 * The visit this row is about, when the office's permit is AT its visit.
 *
 * A permit whose visit is due but unbooked has no visit yet, so no inspector
 * line either.
 */
function visitOf(item: QueueItem): QueueItem['inspection'] {
  return item.clearance?.status === 'for_inspection' ? item.inspection : null
}

/**
 * The status a row wears, which depends on the seat — see the long note in
 * `QueueRow`. Shared by the phone card and the table so the two can never
 * disagree about a row.
 */
function badgeOf(item: QueueItem, ownPermit: boolean) {
  const own = ownPermit ? item.clearance : null
  const ownPermitBadge = own !== null && own.status !== null
  const badge = ownPermitBadge
    ? {
        tone: clearanceStatusMeta(own.status!).tone,
        label: own.status_label ?? clearanceStatusMeta(own.status!).label,
      }
    : {
        /*
         * The FILING's badge, so it has to know whether the filing is
         * finished: `approved` is "Completed" as a status and "Approved" on
         * one still gathering, and an officer told a live filing was
         * Completed would stop looking at it.
         */
        tone: filingStatusMeta(item).tone,
        label: filingStatusMeta(item).label,
      }

  return { badge, ownPermitBadge }
}

/*
 * ── Phone width or not, answered once ─────────────────────────────────────
 *
 * The table and the phone cards are two renderings of one list, and only ONE
 * is mounted. Hiding the other with CSS would keep both in the DOM: every row's
 * link twice, every button twice, and a screen reader — or a test counting
 * rows — meeting the list twice over.
 *
 * 640px is Tailwind's `sm`, the same edge the rest of the app folds at.
 */
const WIDE_QUERY = '(min-width: 640px)'

function subscribeWide(onChange: () => void) {
  const media = window.matchMedia(WIDE_QUERY)
  media.addEventListener('change', onChange)

  return () => media.removeEventListener('change', onChange)
}

function useWideScreen(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true,
  )
}

function QueueRow({
  item,
  ownPermit,
  showType,
  onClaim,
  onRelease,
  claiming,
  onMarkPaid,
  onRejectReceipt,
}: {
  item: QueueItem
  /**
   * Draw the New / Renewal / Amendment chip?
   *
   * False once the officer has filtered by type: every row is then that
   * type, and the chip is a word repeated down the page. Decided by the
   * list rather than by the row, because only the list knows what the
   * filter is set to.
   */
  showType: boolean
  /** True in a clearance office's seat, false in BPLO's. See `badge` below. */
  ownPermit: boolean
  onClaim?: (item: QueueItem) => void
  onRelease?: (item: QueueItem) => void
  claiming?: boolean
  /**
   * Opens the "mark as paid" confirmation for this row. Undefined for every
   * reader but BPLO staff — the list decides who gets it, the same way it
   * decides `ownPermit`, because only it knows the signed-in reader's seat.
   * The row then draws it only for the officer holding the filing, and only
   * once the owner's receipt is in.
   */
  onMarkPaid?: (item: QueueItem) => void
  /** Opens "Reject receipt" for this row; handed out and drawn exactly as `onMarkPaid` is. */
  onRejectReceipt?: (item: QueueItem) => void
}) {
  /*
   * ── Whose name goes under the row ───────────────────────────────────────
   *
   * Always the officer in charge, on every stage. On 4 October 2026 a visit
   * row named an inspector ACCOUNT here instead, with its own Assign/Unassign;
   * on 5 October the client settled it: *"The officer in charge is still the
   * one to approve or reject the inspection, but he/she must still be able to
   * put the inspector name just for the record."* So the OIC line stays, and a
   * visit row adds the typed inspector name beneath it.
   */
  const visit = visitOf(item)
  const holder = {
    name: item.officer?.name ?? null,
    canClaim: item.canClaim,
    canAct: item.canAct,
    mine: item.mine,
  }

  /*
   * ── Which status the badge shows, which depends on the seat ────────────
   *
   * BPLO gets the FILING's. It owns the filing end to end — both its
   * approvals are about the whole application — so "Awaiting Other Permits"
   * is precisely its situation.
   *
   * An office gets its OWN permit's, and the client's reasoning is the whole
   * of it: *"As someone from other permits' office, I think I shouldn't care
   * on the other permits since they are independent of each other, so no
   * need to show Awaiting Other Permits."* (17 September 2026.) The five
   * clearances move independently. A sanitary officer reading "Awaiting
   * Other Permits" beside their own row is being told about four offices'
   * work and nothing about theirs — and the row was already at For Approval
   * FOR THEM, which is the one fact the badge had room for and was not
   * saying.
   *
   * `status` is nullable — AssignmentResource sends null for a permit type
   * with no pivot row — so the guard is on the STATUS and not just on the
   * clearance object. Without it the badge would read "Available", which is
   * the label status.ts gives an absent status, on a row an office holds.
   * The fallback is deliberate rather than incidental: a Pending Payment row
   * is an application that no clearance office has yet, and showing the
   * filing's status there is better than showing none.
   */
  const { badge } = badgeOf(item, ownPermit)
  const body = (
    <>
      {/*
        Layout only. The colour — background, text AND border — comes from
        TONE_CLASSES, so no text colour can live in this string: two
        same-specificity Tailwind utilities are resolved by stylesheet order
        rather than by where they sit here, and the two would have fought
        unpredictably instead of the later one winning.

        A bar across the top, not a stripe down the side. See `CARD` for why.
      */}
      <span
        className={`block border-b px-5 py-2 text-center text-sm font-bold leading-tight ${TONE_CLASSES[badge.tone]}`}
      >
        {badge.label}
      </span>
      <div className="min-w-0 flex-1 px-5 py-4">
        {/*
          `break-words`, not `truncate`. In a third-width card a truncated
          business name loses the part that distinguishes two branches of the
          same shop, and the card is tall enough to wrap.
        */}
        <p className="break-words text-[17px] font-bold leading-snug text-ink">{item.name}</p>
        {/*
          * The tracking ID, on the row, in its own right.
          *
          * It was searchable on both feeds and never once printed, so an officer
          * who searched "BIZ-2026-00969" got back a row that did not contain the
          * thing they had searched by — and two filings from one business were
          * the same three lines twice, with nothing on screen to tell them apart.
          * It is also what an applicant quotes over the phone, which makes it the
          * one handle both sides of that call share.
          *
          * One slot holding one of two captions, deliberately, rather than a line
          * added beside the existing one. When the business is gone `nameOf` has
          * already promoted the tracking ID into the heading above; printing it
          * again here would say the same thing twice AND leave the heading looking
          * like an ID with no explanation. The caption that earns the space in
          * that case is the one that explains the heading. Either way the row
          * carries the tracking ID exactly once.
          */}
        <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">
          {item.nameIsFallback ? 'Business removed from the register' : (item.ban ?? item.trackingId)}
          {/*
            A quiet outline, not a second coloured chip: the row already has
            one on the right and it means the STAGE. Two coloured chips would
            compete and invite being read as one scale. Beside the tracking
            ID, which is the other thing here that identifies rather than
            progresses.
          */}
          {showType && item.type && (
            <span className="rounded border border-royal/40 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-royal">
              {TYPE_LABEL[item.type] ?? item.type}
            </span>
          )}
        </p>
        {item.owner && <p className="mt-0.5 text-sm text-ink-secondary">{item.owner}</p>}
        {whatWhere(item) && <p className="mt-0.5 text-xs text-ink-muted">{whatWhere(item)}</p>}
        <p className="mt-0.5 text-sm italic text-ink-muted">
          {item.href ? formatDateTime(item.at) : `Filed ${formatDateTime(item.at)}`}
        </p>
        {/*
          * A Pending Payment row does not open, and used to say why in a
          * sentence here ("Waiting on the applicant's payment. It reaches an
          * office for review once BPLO has approved the form and the fees are
          * settled."). Removed 6 October 2026 (Ken: no descriptions on Manage
          * Applications); the Pending Payment badge across the top says it.
          */}
        {/*
          * Which permit this row is, and where it has got to.
          *
          * Without it the four other offices' rows are indistinguishable: they
          * share the filing, the business and the tracking ID, and the only
          * thing that differs is the permit — which was the one fact the row did
          * not carry. An officer with sanitary and fire work on the same
          * business saw the same three lines twice.
          *
          * The office's own name is deliberately absent. Every row in this queue
          * belongs to the reader's office, so printing it would repeat the same
          * word down the page; the PERMIT is what varies.
          */}
      </div>
      {/*
        * Whether the fees are settled — and NOT the filing's stage, which is
        * what it looked like it was saying.
        *
        * ── And then the chip stopped being about payment at all ───────────
        *
        * "Unpaid" said the one thing that chip knew, and by 16 September 2026
        * that was too little. It varied by one row in three on the tab this
        * screen opens on, and the status it was derived from carries the
        * payment fact anyway — anything past `pending_payment` is paid.
        *
        * So the slot shows the STATUS, in the same tone the applicant's Track
        * badges and status guide use, from the same `applicationStatusMeta`.
        * Two things follow. A filing waiting on BPLO is now visibly not the
        * same as one returned to the applicant, where both used to wear an
        * identical orange "Unpaid". And the officer and the applicant finally
        * describe a row the same way, in the same colour, which is the whole
        * reason the tones live in one table.
        *
        * Which status, and why it differs by seat, is set out at `badge`.
        */}
    </>
  )

  return (
    /*
     * `flex-col` on the item itself, because the card and the holder footer
     * below it are two siblings that together fill one grid cell — without it
     * the footer would sit wherever the card's own height left it and three
     * cards in a row would end with their footers at three different heights.
     */
    <li className="flex flex-col overflow-hidden rounded-lg bg-white shadow-card transition-shadow has-[>a:hover]:shadow-raised">
      {item.href ? (
        <Link
          to={item.href}
          className={`${CARD} focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-royal`}
        >
          {body}
        </Link>
      ) : (
        <div className={CARD}>{body}</div>
      )}
      {/*
        * Who holds the case, under the row rather than inside it.
        *
        * Outside the Link on purpose: Claim is a button and the row is an
        * anchor, and a button inside an anchor is both invalid markup and a
        * control that navigates when pressed by a keyboard.
        *
        * A Pending Payment row has one too since the thesis panel's revisions:
        * BPLO's assignment, because only its holder may mark the bill paid and
        * an unheld filing is taken here first. A row with no assignment at all
        * says nothing.
        */}
      {item.assignmentId !== null && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-line px-5 py-3">
          <p className="text-sm text-ink-secondary">
            {holder.name ? (
              <>
                <span className="text-ink-muted">Officer in charge: </span>
                <span className="font-semibold text-ink">{holder.name}</span>
                {!holder.canAct && <span className="text-ink-muted"> · read-only for you</span>}
              </>
            ) : (
              <span className="text-ink-muted">Not yet taken by anyone</span>
            )}
          </p>
          {holder.canClaim && onClaim && (
            <button
              type="button"
              onClick={() => onClaim(item)}
              aria-disabled={claiming || undefined}
              className="tap-44 ml-auto rounded-full bg-royal px-4 py-1.5 text-xs font-semibold text-white hover:bg-royal-hover aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            >
              {claiming ? 'Assigning…' : 'Assign to Me'}
            </button>
          )}
          {/*
            * Putting it down again.
            *
            * Only on rows this reader holds — `mine` is the payload's answer,
            * not an id comparison here. Claiming is one click and was
            * irreversible without the super admin, which is what stops officers
            * using it: a mis-click, or a case that turns out to be a
            * colleague's area, needed an admin to unpick.
            *
            * Quiet styling on purpose. It sits beside "Assign to Me" in the
            * same strip, and an outline button is how the row says this is the
            * undo rather than the action.
            */}
          {holder.mine && onRelease && (
            <button
              type="button"
              onClick={() => onRelease(item)}
              aria-disabled={claiming || undefined}
              className="tap-44 ml-auto rounded-full border border-line px-4 py-1.5 text-xs font-semibold text-ink-secondary hover:bg-canvas aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            >
              {claiming ? 'Releasing…' : 'Unassign from me'}
            </button>
          )}
          {/*
            * The inspector's name, typed for the record (client, 5 October
            * 2026). Full width so it wraps under the OIC line rather than
            * squeezing beside the buttons.
            */}
          {visit && (
            <div className="w-full">
              <InspectorNameField
                inspectionId={visit.id}
                name={visit.inspector_name}
                canEdit={visit.can_name_inspector}
                label="Inspector"
                context={item.name}
              />
            </div>
          )}
        </div>
      )}
      {/*
        * The owner's receipt, and "Mark as paid", on a Pending Payment row.
        *
        * Outside the Link, same reasoning as Claim above — a button inside an
        * anchor is invalid markup and would navigate on a keyboard press. Only
        * BPLO is handed `onMarkPaid`, and since the thesis panel's revisions
        * (matrix item 1) only the officer HOLDING the filing sees the button:
        * a colleague's filing, or one nobody has taken, draws none — taking it
        * is the strip above. The server refuses everyone else regardless.
        *
        * Since 3 November 2026 (Ken) Mark as paid also waits for the owner's
        * receipt, here and on the server. Every reader the list tells about
        * receipts sees which it is — none yet, or the one sent, by its OR —
        * and the holder alone judges it: Mark as paid, or Reject receipt,
        * which asks why (RejectReceiptDialog). A row the server said nothing
        * about (`pendingProof` undefined) draws nothing.
        */}
      {item.status === 'pending_payment' && item.pendingProof !== undefined && (
        <div className="space-y-2.5 border-t border-line px-5 py-3">
          <p className="text-sm text-ink-secondary">
            {item.pendingProof === null ? (
              'Waiting for the owner’s receipt.'
            ) : item.pendingProof.or_number ? (
              <>
                Receipt sent: OR <span className="tnum font-semibold text-ink">{item.pendingProof.or_number}</span>
              </>
            ) : (
              'Receipt sent.'
            )}
          </p>
          {/*
            * Side by side, the undo-styled one first, in two equal columns —
            * which a three-across card at 1440px only just holds, so each
            * column has a floor and the pair stacks on a card too narrow for
            * both rather than squeezing a label.
            */}
          {item.pendingProof && item.mine && onMarkPaid && onRejectReceipt && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-2">
              <button
                type="button"
                onClick={() => onRejectReceipt(item)}
                className="whitespace-nowrap rounded-full border border-line px-2 py-1.5 text-xs font-semibold text-ink-secondary hover:bg-canvas"
              >
                Reject receipt
              </button>
              <button
                type="button"
                onClick={() => onMarkPaid(item)}
                className="whitespace-nowrap rounded-full bg-royal px-2 py-1.5 text-xs font-semibold text-white hover:bg-royal-hover"
              >
                Mark as paid
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  )
}

/*
 * ── The table (client, 19 October 2026) ───────────────────────────────────
 *
 * *"The manage application part should be in table format, not in card
 * format."* Asked how to keep it usable with every action in one view, the
 * client picked a PINNED Actions column over a ⋯ menu: an officer's buttons
 * stay on screen at the right edge however far the table scrolls sideways,
 * and nothing is folded away behind a click.
 *
 * The cards were three to a row (24 September 2026); a table scans faster
 * down a column — which filing is overdue, which is unassigned — and that is
 * the reading a queue is for.
 *
 * Sticky on both edges. Business on the left so a reader scrolled sideways
 * still knows which row they are on; Actions on the right so the buttons
 * never scroll away. The scroller is also the vertical scroller (`max-h`),
 * because a sticky header only sticks inside its nearest scrolling ancestor
 * and `overflow-x: auto` makes the table's box that ancestor whatever else is
 * set — so the header stays put by giving the box its own height.
 *
 * Phone width does not get the table: below 640px it is the stacked cards
 * (`QueueRow`), one to a row, so there is no sideways page scroll at all.
 *
 * No clickable column headers. The order is the Sort menu's, and two of its
 * three orders are the browser re-sorting rows the API sent in its own fixed
 * order (see `serverSort`); a header that sorted would be a second control
 * for the same thing, with no server column ordering behind it.
 */
function QueueTable({
  items,
  ownPermit,
  onClaim,
  onRelease,
  claimingId,
  onMarkPaid,
  onRejectReceipt,
}: {
  items: QueueItem[]
  ownPermit: boolean
  onClaim: (item: QueueItem) => void
  onRelease: (item: QueueItem) => void
  claimingId: number | null
  onMarkPaid?: (item: QueueItem) => void
  /** Opens "Reject receipt" for a row; handed out exactly as `onMarkPaid` is. */
  onRejectReceipt?: (item: QueueItem) => void
}) {
  const navigate = useNavigate()

  /*
   * The whole row opens the filing, for a mouse. The keyboard's way in is the
   * business name, which is a real link — a `<tr>` with a tabindex and a
   * click handler would be a row a screen reader announces as nothing.
   *
   * Clicks that land on a control in the row are that control's, and a drag
   * that selected text (a tracking ID being copied) is not a click on the row.
   */
  function openRow(e: MouseEvent<HTMLTableRowElement>, href: string | null) {
    if (!href) return
    const target = e.target as HTMLElement
    if (target.closest('a, button, input, textarea, select, label, [role="button"]')) return
    if (window.getSelection()?.toString()) return
    if (e.ctrlKey || e.metaKey) {
      window.open(href, '_blank', 'noopener')
      return
    }
    navigate(href)
  }

  const th =
    'sticky top-0 z-20 whitespace-nowrap border-b border-line bg-[#f3f6fb] px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted'
  /*
   * Every cell paints its own background, zebra and hover included. A sticky
   * cell has to be opaque or the columns scrolling under it show through, and
   * the row's tint has to reach the sticky cells too or a hovered row would
   * read as three separate pieces.
   */
  const td = 'border-b border-line/70 bg-white px-3 py-2.5 align-middle group-even:bg-[#f7f9fd] group-hover:bg-royal-tint'
  const btn =
    'inline-flex items-center justify-center whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors aria-disabled:cursor-not-allowed aria-disabled:opacity-60'
  const primary = `${btn} bg-royal text-white hover:bg-royal-hover`
  const secondary = `${btn} border border-royal/50 bg-white text-royal hover:bg-royal-tint`
  const quiet = `${btn} border border-line bg-white text-ink-secondary hover:bg-canvas`

  return (
    <div className="overflow-hidden rounded-xl bg-white shadow-card">
      {/*
        Focusable and labelled because it scrolls: a region that scrolls but
        cannot be reached by keyboard hides every column past the fold from a
        reader without a mouse (the same reasoning as the Permits table).
      */}
      <div
        className="max-h-[calc(100dvh-9rem)] overflow-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-royal"
        tabIndex={0}
        role="region"
        aria-label="Applications in this queue"
      >
        <table className="w-full border-separate border-spacing-0 text-left text-sm">
          <thead>
            <tr>
              <th scope="col" className={`${th} left-0 z-30 border-r`}>
                Business
              </th>
              <th scope="col" className={th}>
                Status
              </th>
              {/*
                Five columns, not eight (20 October 2026). Client, of the table
                scrolling sideways: *"Can you do something where I don't need
                to scroll anymore? Compact the spaces too if necessary."* Type
                rides with the tracking ID. The Due column went the same day
                ("No need to put Due. Remove it please."), and the permit line
                under the status ("does this still matter? Remove please.").
              */}
              <th scope="col" className={th}>
                Received
              </th>
              <th scope="col" className={th}>
                Officer
              </th>
              <th scope="col" className={`${th} right-0 z-30 border-l`}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const { badge } = badgeOf(item, ownPermit)
              const visit = visitOf(item)
              const claiming = claimingId !== null && claimingId === item.assignmentId
              const who = `${item.trackingId}, ${item.name}`
              const canClaim = item.canClaim
              const canRelease = item.mine
              /*
               * The counter receipt, as the card has it (release/matrix-
               * revisions, 3 November 2026): Mark as paid waits for the
               * owner's receipt, and the holder alone judges it — Mark as paid
               * or Reject receipt.
               */
              const canMarkPaid =
                item.pendingProof != null && item.mine && onMarkPaid !== undefined && onRejectReceipt !== undefined

              return (
                <tr
                  key={item.key}
                  className={`group ${item.href ? 'cursor-pointer' : ''}`}
                  onClick={(e) => openRow(e, item.href)}
                >
                  {/* Business: the row's name, its tracking ID and who filed it. */}
                  <th
                    scope="row"
                    className={`${td} sticky left-0 z-10 min-w-[13rem] max-w-[20rem] border-r border-r-line text-left font-normal`}
                  >
                    {item.href ? (
                      <Link
                        to={item.href}
                        className="block rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-royal"
                      >
                        <span className="block break-words font-bold leading-snug text-ink group-hover:text-royal">
                          {item.name}
                        </span>
                        <span className="tnum mt-0.5 block text-xs font-semibold uppercase tracking-wide text-ink-muted">
                          {item.nameIsFallback ? 'Business removed from the register' : (item.ban ?? item.trackingId)}
                        </span>
                      </Link>
                    ) : (
                      <>
                        <span className="block break-words font-bold leading-snug text-ink">{item.name}</span>
                        <span className="tnum mt-0.5 block text-xs font-semibold uppercase tracking-wide text-ink-muted">
                          {item.nameIsFallback ? 'Business removed from the register' : (item.ban ?? item.trackingId)}
                        </span>
                      </>
                    )}
                    {item.owner && (
                      <span className="mt-0.5 block truncate text-xs text-ink-secondary" title={item.owner}>
                        {item.owner}
                      </span>
                    )}
                    {whatWhere(item) && (
                      <span className="mt-0.5 block truncate text-xs text-ink-muted" title={whatWhere(item) ?? undefined}>
                        {whatWhere(item)}
                      </span>
                    )}
                    <span
                      className={`mt-1 inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                        TYPE_TONE[item.type] ?? 'border-royal/40 text-royal'
                      }`}
                    >
                      {TYPE_LABEL[item.type] ?? item.type}
                    </span>
                  </th>

                  {/* The status, and on Pending Payment whether the owner's receipt is in. */}
                  <td className={td}>
                    <span
                      className={`inline-block rounded-md border px-2.5 py-1 text-xs font-bold leading-tight ${TONE_CLASSES[badge.tone]}`}
                    >
                      {badge.label}
                    </span>
                    {item.status === 'pending_payment' && item.pendingProof !== undefined && (
                      <span className="mt-1 block text-xs text-ink-secondary">
                        {item.pendingProof === null ? (
                          'Waiting for the owner’s receipt.'
                        ) : item.pendingProof.or_number ? (
                          <>
                            Receipt sent: OR <span className="tnum font-semibold text-ink">{item.pendingProof.or_number}</span>
                          </>
                        ) : (
                          'Receipt sent.'
                        )}
                      </span>
                    )}
                  </td>

                  {/* When the row arrived. */}
                  <td className={`${td} whitespace-nowrap text-ink-secondary`}>
                    {item.at ? (
                      <>
                        {item.href ? '' : 'Filed '}
                        {formatDate(item.at)}
                      </>
                    ) : (
                      <span className="text-ink-muted">—</span>
                    )}
                  </td>

                  <td className={td}>
                    {item.assignmentId === null ? (
                      // Not routed yet, so nobody can hold it; see QueueRow.
                      <span className="text-ink-muted">—</span>
                    ) : (
                      <>
                        {item.officer?.name ? (
                          <span className="block font-semibold text-ink">{item.officer.name}</span>
                        ) : (
                          <span className="block text-ink-muted">Unassigned</span>
                        )}
                        {item.officer?.name && !item.canAct && (
                          <span className="block text-xs text-ink-muted">read-only for you</span>
                        )}
                        {visit && (
                          <div className="mt-1">
                            <InspectorNameField
                              inspectionId={visit.id}
                              name={visit.inspector_name}
                              canEdit={visit.can_name_inspector}
                              label="Inspector"
                              context={item.name}
                            />
                          </div>
                        )}
                      </>
                    )}
                  </td>

                  {/*
                    Pinned. Labelled buttons, never icons alone and never a menu
                    — the client chose this over a ⋯ menu. Each name carries the
                    tracking ID, because a column of twenty-five "Open" buttons
                    is twenty-five identical stops to a screen reader (§6.2).
                  */}
                  <td className={`${td} sticky right-0 z-10 w-px border-l border-l-line`}>
                    {/*
                      Stacked, one button per line: side by side they made this
                      column the widest in the table, and it is the reason the
                      table scrolled (20 October 2026).
                    */}
                    <div className="flex flex-col items-stretch gap-1.5">
                      {item.href && (
                        <button
                          type="button"
                          onClick={() => navigate(item.href!)}
                          aria-label={`Open ${who}`}
                          className={primary}
                        >
                          Open
                        </button>
                      )}
                      {canClaim && (
                        <button
                          type="button"
                          onClick={() => onClaim(item)}
                          aria-disabled={claiming || undefined}
                          aria-label={`Assign to Me: ${who}`}
                          className={secondary}
                        >
                          {claiming ? 'Assigning…' : 'Assign to Me'}
                        </button>
                      )}
                      {canRelease && (
                        <button
                          type="button"
                          onClick={() => onRelease(item)}
                          aria-disabled={claiming || undefined}
                          aria-label={`Unassign from me: ${who}`}
                          className={quiet}
                        >
                          {claiming ? 'Releasing…' : 'Unassign from me'}
                        </button>
                      )}
                      {canMarkPaid && (
                        <>
                          <button
                            type="button"
                            onClick={() => onMarkPaid!(item)}
                            aria-label={`Mark as paid: ${who}`}
                            className={primary}
                          >
                            Mark as paid
                          </button>
                          <button
                            type="button"
                            onClick={() => onRejectReceipt!(item)}
                            aria-label={`Reject receipt: ${who}`}
                            className={quiet}
                          >
                            Reject receipt
                          </button>
                        </>
                      )}
                      {!item.href && !canClaim && !canRelease && !canMarkPaid && (
                        <span className="px-2 text-ink-muted">—</span>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/**
 * The officer queue.
 *
 * Every tab is a server-side filter over a paged feed. Splitting the tabs in the
 * browser is what made this fragile: it pulled the office's whole assignment
 * history to show a screenful, and against a paged feed it would have counted
 * one page's rows and presented that as the queue — a number that is always
 * plausible and always wrong. Every tab's total is `meta.total`, counted by the
 * paginator over the same query that produced the rows beside it; see the note
 * on `total` below for why it is not assembled out of anything else.
 */
export function QueuePage() {
  const canReadEveryOffice = useAuth((s) => Boolean(s.user?.permissions.includes(ANY_OFFICE)))
  /*
   * "Mark as paid" is BPLO staff's alone, and since the thesis panel's
   * revisions only the one holding the filing (`QueueRow` asks `mine`). A
   * department check rather than a permission, because Ken's decision names
   * the office, and `application.review`/`application.view_any_office` both
   * describe something wider than "is this reader BPLO".
   */
  const isBplo = useAuth((s) => s.user?.department?.code === 'BPLO')
  /* Table or phone cards; see `useWideScreen`. */
  const wide = useWideScreen()
  /*
   * Opens on every stage, by the client's instruction of 4 October 2026:
   * *"When I open this page, the filter under STAGE is For Approval by
   * default. Turn this into All stages."*
   *
   * The argument for For Approval was that it is the work actually waiting,
   * and that a queue opening on every stage opens on rows nobody is being
   * asked to act on. The client's is the stronger one: an officer opening
   * Manage Applications wants to see what is on their desk, and a default
   * that hides two thirds of it teaches them the screen is empty when it is
   * not — which is the complaint the For Approval empty state already
   * carries a paragraph about.
   */
  const [tab, setTab] = useState<Tab>('all')
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState<QueueItem[]>([])
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortKey>(DEFAULT_SORT)
  /** '' means the whole tab; otherwise one status inside it. */
  const [statusFilter, setStatusFilter] = useState('')
  /** '' means every kind of filing; otherwise new, renewal or amendment (item 97). */
  /*
   * The filing types ticked. Empty means all of them, which is what the
   * "All filings" box says and what every reader below already treats a
   * blank filter as.
   */
  const [filingTypes, setFilingTypes] = useState<ApplicationType[]>([])
  /*
   * The single value the wire and the browser filter still speak in.
   *
   * `/applications` takes a comma-separated `type` and the browser filter
   * matches a set as easily as a value, so this is a join rather than a
   * narrowing — but the empty string still means "no filter", which is the
   * shape four other places already read.
   */
  const filingType = filingTypes.join(',') as '' | ApplicationType
  /** The search the SERVER has been asked for. Pending Payment only; see below. */
  const [serverQuery, setServerQuery] = useState('')
  /*
   * Who holds the case (client §10). '' is All, which is what the officer sees
   * on arrival — the other three are narrowings of it, not a replacement for it.
   *
   * Server-side, like the tab and the search: the queue is paged, and a browser
   * split of one page would tell an officer they hold nothing because their
   * cases are further down the feed.
   */
  const [holder, setHolder] = useState<'' | 'unassigned' | 'mine' | 'others'>('')
  /** The row being claimed, so one press cannot be double-fired. */
  const [claimingId, setClaimingId] = useState<number | null>(null)
  const [claimError, setClaimError] = useState<string | null>(null)
  /*
   * What just happened, said rather than only drawn.
   *
   * Taking a filing or putting it back changes a row the reader is often not
   * looking at — under "Unassigned" the row LEAVES the list, so the only
   * feedback was a list that silently got shorter. A screen-reader user got
   * nothing at all.
   *
   * A live region rather than a dialog: this is the most frequent act on the
   * screen, and a modal would put a dismissal between an officer and every
   * case they take. The message names the business, so it is an account of
   * what happened rather than a tick.
   */
  const [claimMessage, setClaimMessage] = useState<string | null>(null)

  /** The row waiting on the "mark as paid" confirmation, or none. */
  const [confirmPayItem, setConfirmPayItem] = useState<QueueItem | null>(null)
  /** The row whose receipt is being rejected, while RejectReceiptDialog is open. */
  const [rejectReceiptItem, setRejectReceiptItem] = useState<QueueItem | null>(null)

  /*
   * See ANY_OFFICE: an office reviewer would be handed a permanently empty tab,
   * and an empty queue is a claim this screen cannot make to them truthfully.
   *
   * Two tabs are hidden now rather than one. Final Approval joins Pending
   * Payment because it is BPLO's act, not an office's: a filing reaches it only
   * once every clearance is approved, so a sanitary officer's own work on it is
   * finished and the tab could only ever tell them what somebody else owes.
   */
  const BPLO_ONLY_TABS: Tab[] = ['payment', 'final']
  /*
   * For Inspection is the one that runs the other way: it is a clearance's
   * stage, read from the office that inspects, and BPLO holds no clearance.
   * It was on BPLO's row and could never hold a line — see TABS.
   */
  const tabs = TABS.filter((t) =>
    canReadEveryOffice ? t.value !== 'inspection' : !BPLO_ONLY_TABS.includes(t.value),
  ).map((t) => ({ value: t.value, label: tabLabel(t.value, !canReadEveryOffice) }))
  /* Amendment is BPLO's; see BPLO_ONLY_TYPES. */
  const typePills = canReadEveryOffice
    ? TYPE_PILLS
    : TYPE_PILLS.filter((t) => !BPLO_ONLY_TYPES.includes(t.value))
  /*
   * Every tab searches on the server now, not just Pending Payment.
   *
   * The other two used to filter the rows already loaded, and reported it
   * honestly — "Showing 0 of the 13 loaded". Honest and still wrong twice
   * over: a filing past the first page could not be found at all, and the
   * search only ever looked inside the OPEN tab. An officer on For Approval
   * searching a business whose filing had moved on to For Inspection was told
   * "Nothing matches". It matched; it was one tab away.
   *
   * `/assignments` had no `q` at the time, which is why this was scoped to the
   * one tab that reads `/applications`. It has one now, applied inside the
   * department scoping so an office still cannot search its way to a filing it
   * was never routed.
   */
  const searchesOnServer = true

  /*
   * The filter narrows the tab's status list rather than replacing it, so
   * picking a status inside the For Approval tab cannot silently show
   * inspection work.
   *
   * The tab and one of its statuses are now both called "For Approval", and
   * that is not a collision to fix: the tab is what is with the offices awaiting
   * a decision — under review, or sent back — and the status is the first of
   * those two.
   */
  /*
   * The real stages behind "All stages": this seat's own tabs, less the All
   * entry itself. Read off `tabs` rather than listed again, so an office
   * that gains or loses a stage gains or loses it here too.
   */
  const stageTabs = tabs.map((t) => t.value).filter((v): v is Tab => v !== 'all')
  /* Joined, so the fetch below depends on a value that compares by equality. */
  const stageKey = stageTabs.join(',')

  /*
   * On All stages the Filter dropdown offers every status the seat could
   * meet, deduped across the stages it is merging. `TAB_STATUSES.all` is
   * empty precisely so this is derived rather than kept as a third copy.
   */
  const tabStatuses =
    tab === 'all'
      ? [...new Set(stageTabs.flatMap((v) => [...TAB_STATUSES[v]]))]
      : TAB_STATUSES[tab]
  const activeStatuses: readonly ApplicationStatus[] = statusFilter
    ? [statusFilter as ApplicationStatus]
    : tabStatuses
  const statuses = activeStatuses.join(',')
  /*
   * Which of the three server-side filters each tab needs, and — as important —
   * which it must NOT send.
   *
   * For Approval is the only one that asks about the assignment. It is asking
   * "what review is still open for me", and an open assignment is exactly that,
   * for BPLO reading a main form and for an office reading a clearance alike.
   *
   * For Inspection asks the clearance instead. It used to send
   * `status=completed`, on a partition that assumed an assignment stays open
   * until the office's work is done. It does not: `approveClearance()` closes it
   * when the paperwork is accepted, which is BEFORE the site visit. So
   * `completed` now covers both the visit outstanding and the permit issued, and
   * the tab needs the clearance status to tell them apart.
   *
   * Final Approval sends neither. BPLO's assignment there is `completed` —
   * closed by its own first approval and never reopened — and its Business
   * Permit pivot has read `for_approval` since Pending Payment. Both filters
   * would be wrong; the application's status is the whole of the question.
   *
   * Pending Payment gets `undefined` for both and must keep getting them: its
   * rows come from `/applications` and are not assignments at all.
   *
   * A useful side effect of filtering server-side: `meta.total` — and with it
   * the "Showing N of M" line — counts the tab the officer is actually looking
   * at, rather than every assignment the office has ever held.
   */
  const assignmentStatuses = tab === 'approval' ? OPEN_ASSIGNMENT_STATUSES : undefined
  const clearanceStatuses = tab === 'inspection' ? INSPECTION_CLEARANCE_STATUSES : undefined
  /*
   * Which end of the wire narrows by filing type, decided by which endpoint the
   * tab reads and nothing else.
   *
   * `/applications` takes `type` and `/assignments` does not, so Pending Payment
   * gets an exact `meta.total` and the other three get a browser-side match over
   * the rows in hand. Written as one flag read in four places rather than
   * `tab === 'payment'` repeated, because the day the assignment feed grows a
   * `type` filter this becomes `false` and every consequence follows from it.
   */
  const typeOnServer = tab === 'payment'
  const serverType = typeOnServer ? filingType : ''
  /*
   * The order the endpoint behind THIS tab already returns rows in.
   *
   * Neither takes a `sort` parameter, so this is not a request — it is what the
   * page knows about each feed, and the only reason to know it is that asking
   * for that same order costs nothing: no re-sort matters and no deep page is
   * needed, because page 1 really is the first 25 rows of the order on screen.
   *
   * The two disagree, which is why this cannot be a constant. `/assignments`
   * orders oldest routing first (issue #91, see DEFAULT_SORT) and
   * `/applications` orders `created_at` DESC — so the free sort is "Waiting
   * longest" on the three assignment tabs and "Newest first" on Pending Payment.
   */
  const serverSort: SortKey = tab === 'payment' ? 'newest' : 'waiting'
  /*
   * A deep page buys nothing where the server is doing the searching or the
   * narrowing; it is the browser-side work — the sorts, and the filing type on
   * the three assignment tabs — that needs more rows than fit on a screen,
   * because it can only ever answer over what has been fetched.
   */
  const browserType = typeOnServer ? '' : filingType
  const deep = (searchesOnServer ? sort !== serverSort : isDeep(search, sort, serverSort)) || browserType !== ''
  const perPage = deep ? DEEP_PAGE_SIZE : PAGE_SIZE

  const { data, loading, error, reload } = useAsync(
    () => {
      const request = {
        tab,
        statuses,
        assignmentStatuses,
        clearanceStatuses,
        query: serverQuery,
        type: serverType,
        // Pending Payment reads `/applications`, which cannot narrow by holder;
        // sending the narrowing there would be a parameter that endpoint does
        // not know and a filter the tab cannot honour.
        oic: tab === 'payment' || holder === '' ? undefined : holder,
        page,
        perPage,
      }

      /*
       * One request per stage, merged here, because no single request can
       * ask for them together — see `loadEveryStage`.
       */
      return tab === 'all' ? loadEveryStage(request, stageTabs) : loadPage(request)
    },
    [
      tab,
      // Which stages All is standing for; see `stageKey`.
      stageKey,
      statuses,
      assignmentStatuses,
      clearanceStatuses,
      serverQuery,
      // `serverType` and not `filingType`: on the three browser-filtered tabs it
      // is '' whatever the pills say, so changing the type there does not refire
      // a request that would come back with exactly the same rows.
      serverType,
      holder,
      page,
      perPage,
    ],
  )

  // Paging in extends the list being read; a new tab starts its own list. Merged
  // by key so that Try again after a failed page cannot show its rows twice.
  useEffect(() => {
    if (!data) return
    setRows((prev) => {
      if (data.meta.current_page === 1) return data.items
      const seen = new Set(prev.map((r) => r.key))
      return [...prev, ...data.items.filter((r) => !seen.has(r.key))]
    })
  }, [data])

  /*
   * Any change to what is being asked for restarts the list.
   * Done in the handlers rather than an effect on purpose: an effect would see
   * the new query with the old page number first and fire a request for page 3
   * of a list that no longer exists before correcting itself.
   */
  function restart() {
    setPage(1)
    setRows([])
  }

  /*
   * Typing, turned into a query — the one restart that has to be an effect.
   *
   * It cannot go in `changeSearch` because the request must lag the keystroke
   * (SEARCH_DEBOUNCE_MS), and by the time the timer fires there is no handler
   * left to be in. The hazard the handlers avoid is dodged instead by moving the
   * page number in the same commit as the term: React batches these two, so
   * `useAsync` is never shown the new search beside the old page and cannot fire
   * a request for page 3 of a list that no longer exists.
   *
   * The early return on an unchanged term is what keeps `serverQuery` safe in
   * the dependency list, and clearing it on the way out of the tab is what stops
   * a stale `q` riding along on the next tab's request.
   */
  useEffect(() => {
    if (!searchesOnServer) {
      if (serverQuery !== '') {
        setServerQuery('')
        restart()
      }

      return
    }

    const trimmed = search.trim()
    if (trimmed === serverQuery) return

    const timer = setTimeout(() => {
      setServerQuery(trimmed)
      restart()
    }, SEARCH_DEBOUNCE_MS)

    return () => clearTimeout(timer)
  }, [search, searchesOnServer, serverQuery])

  function selectTab(next: Tab) {
    if (next === tab) return
    setTab(next)
    // The status filter belongs to the tab it was chosen in — For Approval is
    // not one of the inspection tab's statuses, and carrying it across would
    // hand the server a status list that matches nothing.
    setStatusFilter('')
    restart()
  }

  function selectHolder(next: '' | 'unassigned' | 'mine' | 'others') {
    if (next === holder) return
    setHolder(next)
    setClaimError(null)
    setClaimMessage(null)
    restart()
  }

  /*
   * Take the case (client §2).
   *
   * The list is re-read rather than patched in place. A claim changes more than
   * the one row's officer — under "Unassigned" the row must LEAVE the list, and
   * under "Assigned to others" a colleague's claim must appear in it — and a
   * local edit would leave the row sitting under a heading that no longer
   * describes it.
   *
   * A 409 is the ordinary outcome of two officers pressing at once, not a fault:
   * the server's message names who got there first, and it is shown as written
   * rather than replaced by "Something went wrong".
   */
  async function claim(item: QueueItem) {
    if (item.assignmentId === null || claimingId !== null) return
    setClaimingId(item.assignmentId)
    setClaimError(null)
    setClaimMessage(null)
    try {
      await assignments.claim(item.assignmentId)
      setClaimMessage(`${item.name} is yours — you are now the officer in charge.`)
      restart()
      reload()
    } catch (err) {
      setClaimError(toApiError(err).message)
    } finally {
      setClaimingId(null)
    }
  }

  /*
   * Give it back to the office (client: "unassigned to me").
   *
   * Re-read rather than patched, for the reason claim() gives: under "My
   * assigned" a released row must LEAVE the list, and under "Unassigned" it
   * must appear — a local edit leaves it under a heading that no longer
   * describes it.
   */
  async function release(item: QueueItem) {
    if (item.assignmentId === null || claimingId !== null) return
    setClaimingId(item.assignmentId)
    setClaimError(null)
    setClaimMessage(null)
    try {
      await assignments.release(item.assignmentId)
      setClaimMessage(`${item.name} is back with the office. Any officer here can take it.`)
      restart()
      reload()
    } catch (err) {
      setClaimError(toApiError(err).message)
    } finally {
      setClaimingId(null)
    }
  }

  /*
   * BPLO has marked a filing paid at the counter, in MarkPaidDialog — which
   * holds the OR fields and stays open on a refusal, so only success lands here.
   *
   * Re-read rather than patched, for the reason claim() gives: the row holds
   * the balance due only implicitly (it is what the Pending Payment tab is),
   * and once paid it belongs on a different stage entirely — so it has to
   * LEAVE this list, which only a re-read can show reliably.
   */
  function markedPaid(item: QueueItem) {
    setConfirmPayItem(null)
    setClaimError(null)
    setClaimMessage(`${item.name} is marked paid at the counter.`)
    restart()
    reload()
  }

  /*
   * BPLO has rejected the owner's receipt, in RejectReceiptDialog, which stays
   * open on a refusal. Re-read, as above: the card then says it is waiting for
   * the owner's receipt again, and that line is the confirmation — no second
   * sentence saying the same thing above the list.
   */
  function rejectedReceipt() {
    setRejectReceiptItem(null)
    setClaimError(null)
    setClaimMessage(null)
    restart()
    reload()
  }

  function selectStatus(next: string) {
    if (next === statusFilter) return
    setStatusFilter(next)
    restart()
  }

  /**
   * The filing type, restarting the list only when the REQUEST changes (item 97).
   *
   * `restart()` empties `rows` and sets the page to 1, and it is `useAsync`'s
   * dependencies that then refill them. So restarting when nothing in those
   * dependencies moved does not reload the list — it blanks it, permanently,
   * until some other control happens to fire a request. That is the hazard
   * `changeSort` is already written around, and it bites harder here: on the
   * three browser-filtered tabs `serverType` stays '' whatever is pressed, so
   * three of the four tabs are exactly the case where nothing moved.
   *
   * Two things can move. On Pending Payment the type goes into the query, so
   * every press is a new request. Everywhere else only the DEPTH moves, and only
   * as the filter switches on or off: renewal → amendment is the same 200 rows
   * re-matched in the browser, and throwing them away to ask for them again
   * would be a blank list and a round trip for a filter that is already local.
   */
  /*
   * Tick or untick ONE type. '' is the "All filings" box, which clears the
   * rest rather than joining them — "all" and "new and renewal" are two
   * answers to one question, not three ticks.
   */
  function toggleFilingType(next: '' | ApplicationType) {
    const chosen: ApplicationType[] =
      next === ''
        ? []
        : filingTypes.includes(next)
          ? filingTypes.filter((t) => t !== next)
          : [...filingTypes, next]

    const before = filingType
    const after = chosen.join(',')
    if (after === before) return

    const wasDeep = !typeOnServer && before !== ''
    const nowDeep = !typeOnServer && after !== ''
    setFilingTypes(chosen)
    if (typeOnServer || wasDeep !== nowDeep) restart()
  }

  /**
   * Search and sort only restart the list when they change how deep it is
   * fetched. On the server-searched tab the search's restart is the debounce's,
   * above — restarting here as well would throw away the rows on screen a
   * quarter-second before the replacements were even asked for.
   */
  function changeSearch(next: string) {
    setSearch(next)
    if (!searchesOnServer && isDeep(next, sort, serverSort) !== isDeep(search, sort, serverSort)) restart()
  }

  function changeSort(next: SortKey) {
    setSort(next)
    // Against `serverSort`, not a fixed 'newest': what makes a sort free is the
    // tab's own feed already being in it, and the two feeds are in different
    // orders since issue #91.
    const was = searchesOnServer ? sort !== serverSort : isDeep(search, sort, serverSort)
    const now = searchesOnServer ? next !== serverSort : isDeep(search, next, serverSort)
    if (was !== now) restart()
  }

  /*
   * The denominator, taken from the same query as the numerator.
   *
   * `meta.total` is what the paginator counted over the very query that returned
   * these rows: the tab's status list, the assignment-status half of the
   * partition and the search term, all applied. So "Showing 1 of 1" is
   * arithmetic on one question rather than on two.
   *
   * The assignment tabs used to sum `meta.application_status_counts` across the
   * tab's statuses instead, and that breakdown is a SECOND query — one that does
   * not carry `q`. A search matching a single filing therefore announced
   * "Showing 1 of 12 matching “BIZ-2026-00969”" while `meta.total` sat correctly
   * at 1 in the same payload. Twelve was a truthful answer to a question nobody
   * had asked.
   *
   * Fixed by dropping the summation rather than by teaching the counts about
   * `q`, because this is the third denominator this screen has quoted from
   * somewhere other than the rows — "Showing 0 of the 13 loaded" was the second
   * — and re-syncing two queries only holds until the next filter is added to
   * one of them. Nothing summed is nothing left to drift.
   *
   * No precision is lost by it: `/assignments` filters on `application_status`
   * server-side, so its `total` already IS this tab's total. OfficerQueueFilterTest
   * asserts exactly that — every per-status count equals the total of asking for
   * that status on its own — which is what makes the breakdown a reconstruction
   * of a number the payload was already carrying.
   */
  const total = data?.meta.total ?? 0
  const hasMore = data ? data.meta.current_page < data.meta.last_page : false
  const firstLoad = loading && rows.length === 0

  /** Status options for the tab in hand — a tab never offers a status it excludes. */
  const statusOptions: SortFilterOption[] = [
    /*
     * "All in All stages" is what the template would have produced on the
     * merged stage, which says nothing twice. The status filter is the only
     * question left open there, so it names that instead.
     */
    {
      value: '',
      label: tab === 'all' ? 'Any status' : `All in ${tabLabel(tab, !canReadEveryOffice)}`,
    },
    ...tabStatuses.map((s) => ({
      value: s,
      label: STATUS_IN_TAB[tab][s] ?? applicationStatusMeta(s).label,
    })),
  ]

  const needle = search.trim().toLowerCase()
  // Empty on the server-searched tab: the rows in hand are already the matches,
  // and filtering them again would only re-apply the same rule less well.
  const browserNeedle = searchesOnServer ? '' : needle
  const visible = rows
    .filter((item) => matchesSearch(item, browserNeedle))
    // Empty on Pending Payment, where `/applications?type=` has already done it
    // — matching the same rule twice would only re-apply it over fewer rows.
    /*
     * Any of the ticked types. `browserType` is the joined list, so this
     * splits it back rather than comparing against a string that may hold
     * two values — which would match neither.
     */
    .filter((item) => browserType === '' || browserType.split(',').includes(item.type))
    // Copied before sorting: `rows` is state, and Array.prototype.sort is in
    // place — sorting it directly would rewrite the accumulated pages.
    .slice()
    .sort((a, b) => {
      /*
       * A row with no timestamp goes LAST here, not first.
       *
       * `atMs` is 0 when the row has no clock, which under an ascending compare
       * sorts it to the very top — and the top of this queue now means "closest
       * to breaching RA 11032". `AssignmentController` states the same rule in
       * SQL (`orderByRaw('assigned_at is null')`, whose note explains that
       * SQLite sorts NULL first and Postgres last, so neither default could be
       * relied on); a browser comparator that disagreed with it would reorder
       * the page it was handed and put an un-routed row above every real one.
       * There are none today — 0 of 6,209 — which is exactly why this would go
       * unnoticed until the one that fixes itself to the top of every office's
       * queue appears.
       */
      if (sort === 'waiting') {
        if (a.atMs === 0 || b.atMs === 0) return a.atMs === b.atMs ? 0 : a.atMs === 0 ? 1 : -1
        return a.atMs - b.atMs
      }
      // Rows whose business is gone are keyed by tracking ID on screen, so that
      // is what they sort by too — `name` already holds the fallback.
      if (sort === 'business') return a.name.localeCompare(b.name)
      return b.atMs - a.atMs
    })

  const sortLabel = SORTS.find((s) => s.value === sort)?.label.toLowerCase() ?? 'waiting longest'
  const partial = rows.length < total
  const narrowed = Boolean(needle || statusFilter || filingType)

  /*
   * What this screen is actually showing, in one sentence, announced.
   *
   * A first page must never read as the whole list — and neither must a search
   * over one. Where the browser is searching, the count is stated against the
   * rows loaded and the queue total is given beside it, so an officer can see
   * that "2 matches" means two out of 200 read, not two in the register.
   *
   * Where the SERVER is searching, that hedge would be a different kind of lie:
   * `meta.total` counts every filing matching the term, not every filing on the
   * page, so "Showing 1 of 1" is exactly true and saying "of the 25 loaded"
   * would understate a search that really did cover the register. The sort is
   * still the browser's, so a non-default sort keeps its caveat.
   *
   * ── And so does the filing type, on the three tabs that match it here ─────
   *
   * That branch comes FIRST because it is the only one of the three that can be
   * wrong about its own numerator. Everywhere else `rows.length` is what is on
   * screen; where the browser is filtering, `rows` holds the fetched page and
   * `visible` holds what survived it, and quoting the first would announce 200
   * rows above a list of six. `meta.total` is no better as a denominator there —
   * the server counted a query that never heard of the filter — so the count is
   * stated against the rows LOADED, with the queue total beside it, which is the
   * same hedge the browser-search branch below already carries and for the same
   * reason. Pending Payment does not take this branch: `browserType` is '' there
   * because the server did the narrowing, and "Showing 2 of 2" is exactly true.
   */


  /**
   * What to say when the queue comes back with nothing in it.
   *
   * ── Assembled, because two branches each added a dimension ───────────
   *
   * `dev` named the FILING TYPE here ("No renewals in this queue") and
   * `mike` named the HOLDER ("You are not holding any filings in this office
   * yet"). Neither knew about the other, and both wrote their own nest of
   * ternaries inside the summary — carrying both that way would have been six
   * levels deep, so the clauses are built rather than enumerated.
   *
   * Most specific first, and holder beats type deliberately: an officer who
   * filtered to "mine" is asking about their own desk, and "you are not
   * holding any renewals" answers that better than "no renewals here". A
   * search term beats both — it is the narrowest thing they did.
   */
  const emptyLine = ((): string => {
    const what = browserType ? TYPE_PLURAL[browserType] : 'filings'

    if (needle) return `Nothing in this queue matches “${search.trim()}”.`
    if (holder === 'mine') return `You are not holding any ${what} in this office yet.`
    if (holder === 'unassigned') {
      return `Every one of this office’s ${what} is already with an officer.`
    }
    if (holder === 'others') return `No ${what} here are with another officer.`
    if (browserType) return `No ${what} in this queue.`

    return 'Nothing in this queue right now.'
  })()

  const summary = firstLoad
    ? 'Loading the queue…'
    : error
      ? ''
      : browserType
        ? visible.length === 0
          ? emptyLine
          : `Showing ${visible.length.toLocaleString()} ${TYPE_PLURAL[browserType]} of the ` +
            `${rows.length.toLocaleString()} loaded` +
            `${partial ? ` (${total.toLocaleString()} in this queue)` : ''}, ${sortLabel}.` +
            `${partial ? ' Load more to reach the rest.' : ''}`
        : searchesOnServer
          ? rows.length === 0
            ? emptyLine
            : `Showing ${rows.length.toLocaleString()} of ${total.toLocaleString()}` +
              `${needle ? ` matching “${search.trim()}”` : ''}, ${sortLabel}.` +
              // Only a sort the SERVER did not already do leaves the rest
              // unsorted; asking for the order the feed arrives in sorts nothing.
              `${sort !== serverSort && partial ? ' Load more to sort the rest.' : ''}`
          : rows.length === 0
            ? emptyLine
            : needle || sort !== serverSort
              ? `Showing ${visible.length.toLocaleString()} of the ${rows.length.toLocaleString()} loaded` +
                `${partial ? ` (${total.toLocaleString()} in this queue)` : ''}, ${sortLabel}.` +
                `${partial ? ' Load more to reach the rest.' : ''}`
              : `Showing ${rows.length.toLocaleString()} of ${total.toLocaleString()}, ${sortLabel}.`

  function clearSearchAndFilter() {
    setSearch('')
    if (statusFilter) selectStatus('')
    // Through the handler, not `setFilingType`, so the restart-only-when-the-
    // request-changes rule is applied here too rather than restated.
    if (filingType) toggleFilingType('')
    if (!searchesOnServer && isDeep('', sort, serverSort) !== isDeep(search, sort, serverSort)) restart()
  }

  /*
   * Which empty screen to show, keyed on what the officer can see rather than on
   * what came back. Keyed on `visible` and not on `rows` so that a search that
   * found nothing gets the search's empty state and its way out — including on
   * the server-searched tab, where a fruitless search returns no rows at all and
   * would otherwise fall through to "your queue is clear" while the queue is
   * full.
   */
  const nothingToShow = visible.length === 0

  return (
    <div>
      <PageTitle
        right={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-1">
            {/*
              * A placeholder is not an accessible name — it vanishes on the
              * first keystroke — so the field carries a real label, hidden
              * only because the magnifying-glass context is obvious visually.
              */}
            <label htmlFor="queue-search" className="sr-only">
              Search this queue by tracking ID or business name
            </label>
            <input
              id="queue-search"
              type="search"
              value={search}
              onChange={(e) => changeSearch(e.target.value)}
              placeholder="Search tracking ID or business…"
              className="w-64 rounded-lg border border-input-border bg-input px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-royal"
            />
            <SortFilter
              sort={{ value: sort, options: SORTS, onChange: (v) => changeSort(v as SortKey) }}
              filter={{ value: statusFilter, options: statusOptions, onChange: selectStatus }}
            />
          </span>
        }
      >
        Manage Applications
      </PageTitle>

      {/*
        * ── The two rows stack, and the stage row never goes away ────────────
        *
        * The tabs answer WHERE A FILING IS; the sections answer WHOSE DESK IT
        * IS ON. Crossing them is the useful question — "the filings I hold that
        * are waiting on my review" — and both rows stay on screen so the reader
        * can see which two they have chosen.
        *
        * They were briefly exclusive, and that was a fix aimed at the wrong
        * thing. "My assigned" came back empty for a BPLO officer holding four
        * live filings, and the cause was not the stacking: it was that a paid
        * filing at `awaiting_other_permits` appeared in NO tab BPLO could see,
        * so the office's own work was invisible whatever section was chosen.
        * That is fixed where it belongs — Awaiting Other Permits is a tab of
        * its own now, in BPLO's row, and with the stage row honest again the
        * two narrow together without contradicting each other.
        *
        * Pending Payment carries no sections. Those rows are filings no office
        * has been routed yet: no assignment, so nobody to hold one, and every
        * section but All would be empty by construction.
        */}
      {/*
        * ── New / renewal / amendment, FIRST (item 97) ─────────────────────
        *
        * Client's instruction, 17 September 2026: *"please place the
        * application type at the very top."* It reads as the outer question
        * and the two rows below it as narrowings of that, which is also how
        * the work divides: a renewal is a different piece of work from a new
        * registration, and an officer who handles one kind picks it once and
        * then moves between stages inside it.
        *
        * Offered on EVERY tab, unlike the sections below: the type is a fact
        * about the filing and is meaningful wherever a filing appears,
        * including Pending Payment, where "which of these unpaid ones are
        * renewals" is a real question and the holder cannot be asked about.
        *
        * Amendment is dropped for the five clearance offices — see
        * BPLO_ONLY_TYPES.
        *
        * Named as a group because three rows of pills are drawn identically:
        * sighted readers tell them apart by the words on them, and a reader
        * who meets them one button at a time has nothing to tell them apart
        * by at all. The label is what says which question this row answers.
        */}
      {/*
        ── The filters, as a sidebar of checkboxes ────────────────────────

        Three stacked rows of pills across the full width, which the client
        called messy and which cost a third of the screen above the first
        result. On the side they cost nothing vertical, and a box says
        "several of these" where a pill only ever looked like a tab.

        FILING TYPE is multi-select because it can be. STAGE is not, and
        that is the wire rather than a choice: the five stages are two
        endpoints and three filtering strategies — Pending Payment comes
        from /applications, For Approval adds an assignment-status filter,
        For Inspection a clearance-status filter, For Final Approval
        neither, and the feeds sort by opposite rules. Ticking two would
        mean merging, re-sorting and re-paging both, and until that is done
        the "Showing N of M" line would be a lie. Agreed with the client as
        its own piece of work.

        Boxes for what takes several, radios for what takes one, so the
        control says which it is before anybody presses it.
      */}
      <div className="lg:flex lg:items-start lg:gap-6">
        <aside
          className="mb-5 shrink-0 rounded-xl border border-line bg-white px-5 py-4 lg:mb-0 lg:w-60"
          aria-label="Filters"
        >
          <p className="mb-3 text-[11px] font-bold uppercase tracking-wide text-ink-secondary">
            Filters
          </p>

          <fieldset className="mb-4">
            <legend className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-secondary">
              Filing type
            </legend>
            <div className="space-y-1.5">
              {typePills.map((o) => {
                const checked = o.value === '' ? filingTypes.length === 0 : filingTypes.includes(o.value)

                return (
                  <label
                    key={o.value}
                    className="flex cursor-pointer items-center gap-2.5 text-sm text-ink"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleFilingType(o.value)}
                      className="h-4 w-4 shrink-0 rounded border-input-border text-royal focus:ring-royal"
                    />
                    <span>{o.label}</span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          <fieldset className="mb-4">
            <legend className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-secondary">
              Stage
            </legend>
            <div className="space-y-1.5">
              {tabs.map((o) => {
                /*
                  For Final Approval against New only.

                  A new filing's permit is released when the last clearance
                  lands and nobody signs it afterwards, so the pair names
                  work that does not exist.

                  DISABLED, not hidden. `refreshReadiness` still parks a new
                  filing here when BPLO's RA 11032 category was never
                  confirmed — somebody has to set it before a permit is
                  issued against a statutory deadline — and hiding the stage
                  would put that filing out of reach from this screen, which
                  is the bug fixed in this very queue today.
                */
                const impossible =
                  o.value === 'final'
                  && filingTypes.length > 0
                  && filingTypes.every((t) => t === 'new')

                return (
                  <label
                    key={o.value}
                    className={`flex items-center gap-2.5 text-sm ${
                      impossible ? 'cursor-not-allowed text-ink-muted' : 'cursor-pointer text-ink'
                    }`}
                    title={
                      impossible
                        ? 'A new filing completes by itself when its last clearance is issued, so none waits here.'
                        : undefined
                    }
                  >
                    <input
                      type="radio"
                      name="queue-stage"
                      checked={o.value === tab}
                      disabled={impossible}
                      onChange={() => selectTab(o.value)}
                      className="h-4 w-4 shrink-0 border-input-border text-royal focus:ring-royal"
                    />
                    <span>{o.label}</span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          {/*
            Pending Payment reads `/applications`, which cannot narrow by who
            holds the filing (each row says so in its own strip), so the group
            goes rather than offering a narrowing the tab cannot honour.
          */}
          {tab !== 'payment' && (
            <fieldset>
              <legend className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-secondary">
                Officer in charge
              </legend>
              <div className="space-y-1.5">
                {HOLDER_PILLS.map((o) => (
                  <label
                    key={o.value}
                    className="flex cursor-pointer items-center gap-2.5 text-sm text-ink"
                  >
                    <input
                      type="radio"
                      name="queue-holder"
                      checked={o.value === holder}
                      onChange={() => selectHolder(o.value)}
                      className="h-4 w-4 shrink-0 border-input-border text-royal focus:ring-royal"
                    />
                    <span>{o.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
        </aside>

        <div className="min-w-0 flex-1">

      {claimMessage && (
        <p
          role="status"
          className="mb-4 rounded-lg bg-s-green-tint px-3.5 py-2.5 text-sm font-medium text-s-green"
        >
          {claimMessage}
        </p>
      )}

      {claimError && (
        <p role="alert" className="mb-4 rounded-lg bg-s-red-tint px-3.5 py-2.5 text-sm font-medium text-s-red">
          {claimError}
        </p>
      )}

      {/*
        * "Mark as paid" is an owner's permit releasing, not a one-tap undo
        * like Claim — so it asks first, the same way Approve asks on
        * ReviewPage, and since the thesis panel's revisions it takes the OR
        * there too. See MarkPaidDialog.
        */}
      {confirmPayItem && (
        <MarkPaidDialog
          applicationId={confirmPayItem.applicationId}
          trackingId={confirmPayItem.trackingId}
          name={confirmPayItem.name}
          onCancel={() => setConfirmPayItem(null)}
          onPaid={() => markedPaid(confirmPayItem)}
        />
      )}
      {rejectReceiptItem?.pendingProof && (
        <RejectReceiptDialog
          applicationId={rejectReceiptItem.applicationId}
          proofId={rejectReceiptItem.pendingProof.id}
          trackingId={rejectReceiptItem.trackingId}
          name={rejectReceiptItem.name}
          onCancel={() => setRejectReceiptItem(null)}
          onRejected={rejectedReceipt}
        />
      )}

      {/*
        * Mounted unconditionally, not tucked inside the list branch: an
        * aria-live region only announces changes to text it already owns, so
        * one that is unmounted whenever the list is empty stays silent on the
        * single result that matters most — the search that found nothing.
        */}
      {/*
        Kept for screen readers when the list is empty, but not drawn: the
        empty state below says the same thing in its title, and two lines
        saying "nothing here" one above the other is the same fact twice.
      */}
      <p
        role="status"
        aria-live="polite"
        className={!summary ? '' : nothingToShow && !firstLoad && !error ? 'sr-only' : 'mb-3 text-sm text-ink-muted'}
      >
        {summary}
      </p>

      {firstLoad ? (
        <SkeletonList rows={5} />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : nothingToShow && !needle ? (
        <EmptyState
          icon={InboxIcon}
          title={narrowed ? 'Nothing matches these filters' : 'Your queue is clear'}
          description={
            narrowed
              ? /*
                 * ── Name the narrowing that emptied it ─────────────────────
                 *
                 * It said "No application in this queue has that status" for
                 * every narrowing, and that became wrong the moment the type
                 * pills arrived: an officer on Amendment was told the QUEUE
                 * had no filing at that STATUS, which is a claim about the
                 * stage and usually false — the stage is full, of new filings.
                 *
                 * The client hit it immediately, on Amendment × Awaiting Other
                 * Permits: *"Make sure the filtering is appropriate because
                 * there are NO AMENDMENTS that are AWAITING OTHER PERMITS."*
                 * True of the register today and worth saying rather than
                 * leaving them to infer it — but NOT a reason to hide the
                 * combination, because an amendment does reach that stage:
                 * `WorkflowService::attachRequiredPermitTypes` leaves
                 * amendments on the NEW path deliberately, so it attaches all
                 * five clearances and passes through Awaiting Other Permits
                 * exactly as a new filing does. There is simply no amendment on
                 * the register yet, and hiding the pill would hide real rows
                 * the day somebody files one.
                 *
                 * Falls back to naming every filter together when the type is
                 * not the one set: a status or a section is as able to empty
                 * this list, and naming the wrong one sends an officer to
                 * re-check a control that was not holding the rows back.
                 */
                filingType !== ''
                ? `No ${TYPE_PLURAL[filingType]} are at this stage right now. Other types may be — try All filings.`
                : 'No application in this queue matches every filter set above. Try widening one.'
              : tab === 'approval'
                ? /*
                   * Points at the holder filter, because this is where the
                   * screen misleads. A tab is a STAGE, and an office can own
                   * live filings while owing nothing at this one — BPLO's
                   * assignment is marked done the moment it approves the main
                   * form, months before the filing is decided. An officer
                   * holding four live filings was landing on "Your queue is
                   * clear" and reasonably concluding the feature was broken.
                   */
                  'Nothing is waiting on your department’s review at this stage. Unassigned and My assigned above cover every stage.'
                : /*
                   * Every other stage says nothing under the title. Their lines
                   * — "Nothing is on your desk at any stage right now.", "No
                   * filing is waiting on payment right now.", "Nothing is
                   * waiting on BPLO here." and "Nothing your office has
                   * approved is still in progress." — restated "Your queue is
                   * clear" and went on 6 October 2026 (Ken: no descriptions on
                   * Manage Applications).
                   */
                  undefined
          }
        />
      ) : nothingToShow ? (
        <>
          <EmptyState
            icon={InboxIcon}
            title={`Nothing matches “${search.trim()}”`}
            description={
              searchesOnServer
                ? 'The whole queue was searched. Check the tracking ID, or search by the business name instead.'
                : partial
                  ? `Searched the ${rows.length.toLocaleString()} rows loaded so far. Load more to search deeper, or check the tracking ID.`
                  : 'Check the tracking ID, or search by the business name instead.'
            }
          />
          {/* A dead end needs a way out, not just an explanation of itself. */}
          <div className="mt-4 flex justify-center gap-3">
            <button
              type="button"
              onClick={clearSearchAndFilter}
              className="rounded-lg border border-line bg-white px-4 py-2 text-sm font-semibold text-royal transition-colors hover:bg-canvas"
            >
              Clear search
            </button>
            {hasMore && !searchesOnServer && (
              <button
                type="button"
                onClick={() => setPage((p) => p + 1)}
                disabled={loading}
                className="rounded-lg border border-line bg-white px-4 py-2 text-sm font-semibold text-royal transition-colors hover:bg-canvas disabled:cursor-wait disabled:text-ink-muted"
              >
                {loading ? 'Loading…' : 'Load more and keep searching'}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          {/*
            A table from 640px up (client, 19 October 2026 — see QueueTable);
            the stacked cards below that, one to a row, because a table at
            phone width is either a sideways scroll or columns too narrow to
            read.
          */}
          {wide ? (
            <QueueTable
              items={visible}
              ownPermit={!canReadEveryOffice}
              onClaim={claim}
              onRelease={release}
              claimingId={claimingId}
              onMarkPaid={isBplo ? setConfirmPayItem : undefined}
              onRejectReceipt={isBplo ? setRejectReceiptItem : undefined}
            />
          ) : (
            <ul className="grid grid-cols-1 gap-3">
              {visible.map((item) => (
                <QueueRow
                  key={item.key}
                  item={item}
                  ownPermit={!canReadEveryOffice}
                  /* Only while the list is mixed — see the prop's own note. */
                  showType={filingType === ''}
                  onClaim={claim}
                  onRelease={release}
                  claiming={claimingId === item.assignmentId}
                  onMarkPaid={isBplo ? setConfirmPayItem : undefined}
                  onRejectReceipt={isBplo ? setRejectReceiptItem : undefined}
                />
              ))}
            </ul>
          )}
          {hasMore && (
            <button
              type="button"
              onClick={() => setPage((p) => p + 1)}
              disabled={loading}
              className="mt-5 w-full rounded-xl border border-line bg-white py-3 text-sm font-semibold text-royal transition-colors hover:bg-canvas disabled:cursor-wait disabled:text-ink-muted"
            >
              {loading ? 'Loading…' : 'Load more'}
            </button>
          )}
        </>
      )}
        </div>
      </div>
    </div>
  )
}
