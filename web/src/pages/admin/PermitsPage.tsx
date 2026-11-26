import { useEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { permits } from '../../lib/resources'
import { toApiError } from '../../lib/api'
import { useAsync } from '../../lib/useAsync'
import type { PermitRegisterRow } from '../../lib/types'
import { BusinessMapPage } from './BusinessMapPage'
import { ownerProfilePath } from './ownerProfilePath'
import { CertificateNamesDialog } from './CertificateNamesDialog'
import { ChangeStatusDialog, StatusHistoryDialog } from './PermitStatusDialogs'
import { STATUS_TONES } from './permitStatusTones'
import type { PermitSort } from '../../lib/resources'
import { EmptyState, ErrorState, SkeletonList } from '../../components/ui/primitives'
import { PageTitle, ProtoCard, SortFilter, StatusChip } from '../../components/ui/Proto'
import { FileTextIcon } from '../../components/icons'
import { DocumentActions } from '../../components/DocumentActions'
import { useAuth } from '../../stores/auth'
import {
  OFFICES,
  columnsFor,
  officeOf,
  permitCodeForDepartment,
  withNotRenewedColumns,
  type OfficeCode,
  type PermitColumn,
} from './permitColumns'

/*
 * Permits — every certificate the City has issued, as one long table.
 *
 * Issue #103 asked for "a page listing ALL approved permits as a table". It
 * shipped with five columns and the reasoning, written here at the time, that
 * "only the necessary columns" meant the fewest a reader could decide on.
 *
 * The client read that table and asked for the opposite, in plain terms:
 * "ilagay lahat sa isang mahabang table pahaba left to right ... lahat ng info
 * about sa permit na kailangan sa kada office pati mga finill outan kada
 * permit". This is that table.
 *
 * The leading column took two goes. "Mauuna ang BAN" put the business account
 * number first; the clarification named the value rather than the word —
 * "BIZ-2026-0000x tracking id sa pag aapply at pagbayad na ang application,
 * the next permit no. sa permit ng office na inapplyan nya" — and that is the
 * tracking ID, not the BAN. The filing leads, the office's own certificate
 * follows it, and the rest of the record follows both. See the identifier
 * block in `permitColumns.ts`.
 *
 * ── Both halves of the ask, and why they are not in conflict ───────────────
 *
 * Two sentences that look like they pull apart: one long table with everything
 * in it, AND "naka depende kung anong office ito" — each office sees what it
 * needs. They are the same table read two ways, so the office filter decides:
 *
 *   No office chosen  the register. Every shared column plus all five office
 *                     sheets, scrolling sideways. This is the long table.
 *   An office chosen  that office. The shared columns plus its own sheet, and
 *                     the other four sheets drop away.
 *
 * ── What the columns are, and where each comes from ────────────────────────
 *
 * `permitColumns.ts` holds them as data — heading, value and whether the
 * SERVER can sort on it — so the head and the body are drawn from one list and
 * cannot fall out of step. A column in the body but not the head shifts every
 * cell to its right by one, silently, and the table still renders.
 *
 * The face — trade name, owner, address, barangay, city, line of business — is
 * read off the SNAPSHOT taken when the certificate was signed, never off the
 * register as it reads today. See `PermitFace` and the `issued_details`
 * migration.
 *
 * ── Where search, filter, sort and paging run ──────────────────────────────
 *
 * All four on the server now. Sorting used to run in the browser over the 25
 * rows in hand, because `/permits` accepted no ordering; the note here warned
 * against adding an `order` param to "fix" it, since an unknown key is dropped
 * in silence. The endpoint takes `sort` and `dir` against its own whitelist,
 * so the sort reaches the whole register and an unknown key is a 422.
 *
 * Nine columns can be ordered. The office-sheet answers cannot: they live in a
 * JSON column no index reaches, and their headers are plain text rather than
 * buttons — an unsortable header that looked pressable would be a control that
 * appears to work.
 *
 * ── Revoke ─────────────────────────────────────────────────────────────────
 *
 * On this screen since checklist item 23, for BPLO only (`permit.revoke`), and
 * on the Mayor's Permit only [client, 4 October 2026: "paki tanggal ang revoke
 * sa super admin, at bplo, dapat sa bplo ayon lang kaya nyang i revoke"]; the
 * server refuses the rest (PermitController::revoke). It was held back
 * until then on purpose: a revoked permit means a business is trading
 * unlawfully, and a button with no audit, no notice and no public effect
 * behind it would have documented an act nobody authorised. The server does
 * all three now (WorkflowService::revokePermit), so the control exists, on
 * rows that are in force, behind a dialog that names the permit and business
 * and will not proceed without a reason.
 *
 * ── Three things this screen answers besides the table ─────────────────────
 *
 *   Other offices   the five clearances as one view, apart from BPLO's own
 *                   Mayor's Permits (checklist item 18) — an Office choice.
 *   Retired         businesses removed from the register, hidden unless the
 *                   Filter asks for them (checklist item 21).
 *   Map             every business at its pin, by the state of its Mayor's
 *                   Permit (checklist item 16) — BPLO and the super admin.
 */

/**
 * Rows per page, the reader's choice (3 November 2026: "by default … only X
 * businesses shown then put a button … to select how many"). Ten by default:
 * ten rows fit one laptop screen, so the table's foot and its pager are in view
 * without a long scroll. The choice is kept in this browser. 0 is "All"
 * ("this may reach 1000+"): the server's register cap, ALL_ROWS.
 */
const PAGE_SIZES = [10, 25, 50, 100, 0] as const
const ALL_ROWS = 5000
const DEFAULT_PAGE_SIZE = 10

/*
 * ── What stays pinned, by width ─────────────────────────────────────────────
 *
 * From `md` (768px) up, Actions and the lead identifier are both pinned, as
 * the client asked (3 November 2026). Below it they cannot both be: the two
 * columns came to 322px, and a 360px phone's card is 328px wide, so the
 * scrolling part of the table was a 6px slit and nothing past the BAN could
 * ever be brought on screen. At 576px (a desktop at 250%) it was 222px.
 *
 * So below `md` only the identifier is pinned, at the left edge, and Actions
 * is an ordinary first column: it is what the row shows before any scroll,
 * and it slides under the identifier once the reader scrolls sideways. The
 * identifier's heading may wrap there too (`LEAD_NARROW`), which takes the
 * BAN column from 194px to the width of the BAN itself.
 *
 * The row's buttons are 40px tall below `md` (`TAP_NARROW`): at 24px they
 * were hard to hit with a finger. A touch screen gets the same 40px at any
 * width — a tablet at 768px or more had 1,224 of these at 24–26px on the
 * office Homes alone — because the buttons sit 6px apart in a column, too
 * close for `tap-44`'s overhanging hit area, so the buttons themselves grow.
 * A desktop with a mouse keeps its compact pills.
 */
const ACTIONS_CELL = 'w-[8.5rem] min-w-[8.5rem] max-w-[8.5rem]'
const ACTIONS_PIN = 'md:sticky md:left-0'
const AFTER_ACTIONS = 'left-0 md:left-[8.5rem]'
const LEAD_NARROW = 'max-md:w-0 max-md:whitespace-normal'
/*
 * The rule down the identifier's right edge, drawn by the cell. It was a
 * `border-r`, and a table's borders are collapsed (Tailwind's preflight), so
 * the line belonged to the grid rather than to the pinned cell: it showed at
 * rest and scrolled away with the columns the moment the table moved, leaving
 * the rows sliding under the pinned column with nothing to mark its edge.
 *
 * So the border stays, transparent, for the 1px of width it always took, and
 * a 1px `::after` paints the line in the border's own place; the cell is
 * sticky, so the line travels with it. An inset shadow did the same job one
 * pixel to the left without the border's width, which moved every column of
 * the desktop register half a pixel — this keeps the desktop drawn exactly as
 * it was (checked pixel for pixel against the earlier build at 1440px).
 */
const PIN_EDGE = "border-r border-transparent after:absolute after:inset-y-0 after:-right-px after:w-px after:bg-line after:content-['']"
const TAP_NARROW = 'max-md:min-h-10 pointer-coarse:min-h-10'
const PAGE_SIZE_KEY = 'biztrack.permits.pageSize'

function storedPageSize(): number {
  try {
    const n = Number(window.localStorage.getItem(PAGE_SIZE_KEY))
    return (PAGE_SIZES as readonly number[]).includes(n) ? n : DEFAULT_PAGE_SIZE
  } catch {
    return DEFAULT_PAGE_SIZE
  }
}

/** How long to wait before a keystroke becomes a request. Same as Records. */
const SEARCH_DEBOUNCE_MS = 300

/**
 * The status filter — every state a permit can be in.
 *
 * It offered three while nothing wrote Revoked, on the rule "add the option in
 * the same change that adds the writer". This is that change, and Suspended —
 * written since the business permit began being suspended when another office
 * refuses — comes with it.
 */
type StatusFilter =
  | ''
  | 'active'
  | 'expired'
  | 'not_renewed_30'
  | 'suspended'
  | 'suspended_30'
  | 'revoked'
  | 'retired'
  | 'rejected'
  | 'superseded'

/*
 * `suspended_30` is not a status: it asks `suspended_over_days=30` instead.
 * Client, 5 October 2026: *"after 30 days unresolved BPLO sees it in a list
 * and may revoke it with a reason"* — the list is this option, and Change
 * status on its rows is the existing action.
 */
const SUSPENDED_LONG_DAYS = 30

/*
 * `not_renewed_30` is not a status either: it asks `not_renewed_over_days=30`,
 * Business Permits expired over 30 days with no renewal [Ken, 5 October 2026].
 * The owner's notices stop at 30 days, so this is where BPLO picks it up, with
 * the actions it already has on each row (Change status).
 */
const NOT_RENEWED_DAYS = 30

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'expired', label: 'Expired' },
  { value: 'not_renewed_30', label: `Not renewed over ${NOT_RENEWED_DAYS} days` },
  { value: 'suspended', label: 'Suspended' },
  { value: 'suspended_30', label: `Suspended over ${SUSPENDED_LONG_DAYS} days` },
  { value: 'revoked', label: 'Revoked' },
  // Added with Change status [client, 5 October 2026].
  { value: 'retired', label: 'Retired' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'superseded', label: 'Superseded' },
]

/**
 * The Office choice, which is an office's code or one of two groupings.
 *
 * `''` is the whole register, every office's sheet side by side — the long
 * table the client asked for. `OTHER` is checklist item 18's "other permits in
 * a separate view": BPLO's own table is the Mayor's Permit, and the five
 * clearances the other offices issue are the second view, asked of the server
 * as "every type but BUSINESS" rather than five requests.
 */
type OfficeChoice = OfficeCode | '' | typeof OTHER_OFFICES

const OTHER_OFFICES = 'OTHER'

/**
 * Retired businesses — removed from the register, their certificates kept
 * (checklist item 21). Hidden by default: a clerk working the register is
 * working live businesses, and a retired one's permits are history.
 */
type RetiredFilter = 'hide' | 'include' | 'only'

const RETIRED_FILTERS: { value: RetiredFilter; label: string }[] = [
  { value: 'hide', label: 'Hidden' },
  { value: 'include', label: 'Shown with the rest' },
  { value: 'only', label: 'Only retired businesses' },
]

/**
 * May THIS reader change this permit's status? The issuing office — BPLO the
 * Mayor's Permit, CHO its Sanitary Permits, and so on — and the super admin on
 * every office's, with that office's choices — Revoked included on a Mayor's
 * Permit, as BPLO has it [client, 5 October 2026]. The server applies the same rule (PermitController::status).
 */
function mayChangeStatus(
  permit: PermitRegisterRow,
  canChange: boolean,
  ownOffice: OfficeCode | null,
  superAdmin: boolean,
): boolean {
  if (superAdmin) return true
  return canChange && ownOffice !== null && permit.permit_type?.code === ownOffice
}

/*
 * ── The Expiring window is not on this screen ─────────────────────────────
 *
 * It was a filter here — Any / within 30 / 60 / 90 days — and the client took
 * it off [24 September 2026: "sa filter yung 'Expiring Any'"].
 *
 * `expiring_within` remains on the endpoint, documented and covered by tests:
 * it is a real capability, the Renewal Risk screen asks the same question of
 * the same data, and deleting a tested server filter because one page stopped
 * sending it would be throwing away the work rather than the control. Nothing
 * here sends it.
 *
 * The two orderings that answer the same question from the Sort menu —
 * "Expiring soonest" and "Expiring latest" — stay. They narrow nothing, so
 * they are not the control that was removed.
 */

/**
 * The orderings the Sort menu offers, as ORDERINGS rather than as a column and
 * a direction to combine.
 *
 * Nine sortable columns times two directions is eighteen entries, and a reader
 * picking "Valid until, ascending" has to work out for themselves that this
 * means "expiring soonest". A sort menu should name the answer, so these do —
 * and the ten below are the ten an office actually asks for, not the Cartesian
 * product.
 *
 * The column headers still sort, and keep taking any of the nine either way.
 * This is the discoverable half: a header is only found by a reader who
 * already suspects it is pressable.
 *
 * The first entry is the DEFAULT, which is also what the endpoint answers when
 * no sort is named — so "Newest issued" is a true description of an
 * unsorted request rather than a selection the page has to make on arrival.
 */
const SORT_OPTIONS: { value: string; label: string; key: PermitSort; dir: 'asc' | 'desc' }[] = [
  { value: 'issued_at:desc', label: 'Newest issued', key: 'issued_at', dir: 'desc' },
  { value: 'issued_at:asc', label: 'Oldest issued', key: 'issued_at', dir: 'asc' },
  { value: 'valid_until:asc', label: 'Expiring soonest', key: 'valid_until', dir: 'asc' },
  { value: 'valid_until:desc', label: 'Expiring latest', key: 'valid_until', dir: 'desc' },
  { value: 'tracking_id:asc', label: 'Tracking ID (A–Z)', key: 'tracking_id', dir: 'asc' },
  { value: 'permit_number:asc', label: 'Permit no. (A–Z)', key: 'permit_number', dir: 'asc' },
  { value: 'ban:asc', label: 'Business Account No. (A–Z)', key: 'ban', dir: 'asc' },
  { value: 'business:asc', label: 'Business (A–Z)', key: 'business', dir: 'asc' },
  { value: 'permit_type:asc', label: 'Certificate (A–Z)', key: 'permit_type', dir: 'asc' },
  { value: 'status:asc', label: 'Status (A–Z)', key: 'status', dir: 'asc' },
]

interface Sort {
  key: PermitSort
  dir: 'asc' | 'desc'
}

/**
 * What a cell shows for a column belonging to ANOTHER office's sheet.
 *
 * The sheets share field names — `application_type` is on four of the five —
 * and every one of them reads the same `office_form` object. Without this
 * guard a zoning permit's "Nature of Application" would also appear under the
 * Sanitary and CEC headings, which is not a blank cell but a wrong one: it
 * would state that the health office asked a question and got an answer on a
 * filing it never had a sheet for.
 */
function cellFor(row: PermitRegisterRow, column: PermitColumn): string {
  if (column.office && row.permit_type?.code !== column.office) return '—'
  const value = column.value(row)
  return value === null || value.trim() === '' ? '—' : value
}

/*
 * What BPLO reads on another office's tab: enough to know WHICH permit, for
 * WHICH business, and whether it is in force — then the certificate itself in
 * the last column. No office-sheet answers, no uploads, and not the columns
 * that are constant within one office's tab (its certificate name and office).
 * Valid-from and issued-on are left off too: on a clearance they are the same
 * date. Issued-by is left off because it names the OTHER office's officer,
 * which BPLO has no use for — and without these the certificate column fits.
 */
const PERMIT_ONLY_KEYS = new Set([
  'tracking_id',
  'permit_number',
  'ban',
  'business',
  'owner_name',
  'status',
  'valid_until',
])

/** A permit's uploads: a count that expands into View/Download per file. */
function UploadsCell({ permit }: { permit: PermitRegisterRow }) {
  const [open, setOpen] = useState(false)
  const docs = permit.documents

  if (!docs) return <span className="text-xs text-ink-muted">—</span>
  if (docs.length === 0) return <span className="text-xs text-ink-muted">None uploaded</span>

  return (
    <div className="min-w-[13rem]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={`${open ? 'Hide' : 'Show'} ${docs.length} uploaded requirement${docs.length === 1 ? '' : 's'} for ${permit.permit_number}`}
        className={`tap-44 inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-3 py-1 text-xs font-semibold text-ink hover:border-royal hover:text-royal ${TAP_NARROW}`}
      >
        <span aria-hidden="true" className="text-[10px] text-ink-muted">
          {open ? '▾' : '▸'}
        </span>
        {docs.length} file{docs.length === 1 ? '' : 's'}
      </button>
      {open && (
        <ul className="mt-2 space-y-2.5">
          {docs.map((d) => (
            <li key={d.id}>
              {/*
                A file the office asked for after filing, under Other
                Requirements, says so — otherwise it reads as one of the
                requirements filed at the start [client, 4 October 2026].
              */}
              {d.from_request && (
                <div className="mb-1">
                  <StatusChip tone="tint-orange">Other Requirements</StatusChip>
                </div>
              )}
              <p className="text-xs font-semibold text-ink">{d.name}</p>
              <p className="max-w-[16rem] truncate text-[11px] text-ink-muted" title={d.filename}>
                {d.filename}
              </p>
              {d.from_request && (
                <p className="mt-0.5 max-w-[16rem] text-[11px] leading-snug text-ink-muted">
                  Sent by the business owner when the office requested it.
                </p>
              )}
              <div className="mt-1">
                <DocumentActions id={d.id} filename={d.filename} label={d.name} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Which office's permits — a visible tab strip, not a menu entry.
 *
 * One tab per office, named the way staff say it (the department code) with
 * the certificate under it, so "BPLO" and "Mayor's / Business Permit" are read
 * together without a 70-character option. The full office name is the tab's
 * accessible name and its tooltip.
 *
 * It scrolls sideways on a narrow screen rather than wrapping into a block of
 * pills, so the strip stays one line and the table stays where the eye left it.
 */
const OFFICE_TAB_CODES: Record<OfficeCode, string> = {
  BUSINESS: 'BPLO',
  ZONING: 'Zoning',
  SANITARY: 'CHO',
  FSIC: 'BFP',
  OCCUPANCY: 'OBO',
  CEC: 'CENRO',
}

function OfficeTabs({
  value,
  onChange,
  includeAll = true,
}: {
  value: OfficeChoice
  onChange: (v: OfficeChoice) => void
  /** ALL is the super admin's; BPLO is shown its own office and the five others. */
  includeAll?: boolean
}) {
  const tabs: { value: OfficeChoice; short: string; sub: string; full: string }[] = [
    // "ALL", and no "Other offices" tab [client, 4 October 2026]. The OTHER
    // view still exists behind the choice type — a link can open it — but it
    // is not one of the tabs.
    { value: '', short: 'ALL', sub: 'Every permit', full: 'All offices, every permit' },
    ...OFFICES.map((o) => ({
      value: o.code as OfficeChoice,
      short: OFFICE_TAB_CODES[o.code],
      sub: o.name,
      full: `${o.office} — ${o.name}`,
    })),
  ]

  const shown = includeAll ? tabs : tabs.filter((t) => t.value !== '')

  return (
    // Wraps rather than scrolls: at 1440px a one-line strip cut CENRO in half
    // and hid "Other offices" off the edge, and a tab nobody can see is a
    // filter nobody uses.
    <div role="group" aria-label="Office" className="mb-4 overflow-x-auto pb-1">
      {/*
        One straight line [client, 4 October 2026]: seven equal columns. A long
        certificate name wraps inside its own tab rather than pushing the strip
        onto a second row, so every tab stays the same width and the row reads
        as one control. Below `md` it scrolls sideways instead of squeezing
        seven columns into a phone.
      */}
      <div
        className="grid min-w-[44rem] gap-2"
        style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(0, 1fr))` }}
      >
        {shown.map((t) => {
          const active = t.value === value
          return (
            <button
              key={t.value || 'all'}
              type="button"
              aria-pressed={active}
              aria-label={t.full}
              title={t.full}
              onClick={() => onChange(t.value)}
              className={`flex min-w-0 flex-col items-start justify-center rounded-lg border px-3 py-2 text-left transition-colors ${
                active
                  ? 'border-royal bg-royal text-white shadow-card'
                  : 'border-line bg-white text-ink hover:border-royal'
              }`}
            >
              <span className="text-sm font-bold leading-tight">{t.short}</span>
              <span className={`text-[11px] leading-tight ${active ? 'text-white/85' : 'text-ink-muted'}`}>
                {t.sub}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

/**
 * The table's sideways scrollbar, pinned to the bottom of the window while the
 * table is on screen (3 November 2026: "I don't have to scroll to the very
 * bottom before I am able to access the scroll bar for the table"). It is a
 * second scroller as wide as the table, kept in step with it both ways; once
 * the table's own bottom comes into view it settles there, under the last
 * row. Nothing is drawn when the table fits.
 *
 * Below `lg` it rides above the tab bar rather than at the window's edge. The
 * tab bar is fixed there (AppShell's `--tab-bar-h`, plus the phone's safe
 * area), and this bar was drawn on top of it: a 2px line where scrollbars
 * overlay the page (macOS, phones), but where a scrollbar takes room —
 * Windows, zoomed in, which is when this width is reached on a desk — it sat
 * over the tab labels.
 */
function FloatingScrollbar({ target }: { target: RefObject<HTMLDivElement | null> }) {
  const bar = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ scroll: 0, client: 0 })

  useEffect(() => {
    const el = target.current
    const b = bar.current
    if (!el || !b) return
    const measure = () => setSize({ scroll: el.scrollWidth, client: el.clientWidth })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    // Each side copies the other only when they differ, so the echo stops.
    const fromTable = () => {
      if (b.scrollLeft !== el.scrollLeft) b.scrollLeft = el.scrollLeft
    }
    const fromBar = () => {
      if (el.scrollLeft !== b.scrollLeft) el.scrollLeft = b.scrollLeft
    }
    el.addEventListener('scroll', fromTable, { passive: true })
    b.addEventListener('scroll', fromBar, { passive: true })
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', fromTable)
      b.removeEventListener('scroll', fromBar)
    }
  }, [target])

  return (
    <div
      ref={bar}
      aria-hidden="true"
      className={`sticky bottom-0 z-30 overflow-x-auto overflow-y-hidden border-t border-line bg-white max-lg:bottom-[calc(var(--tab-bar-h)+env(safe-area-inset-bottom))] ${
        size.scroll > size.client + 1 ? '' : 'hidden'
      }`}
    >
      <div style={{ width: size.scroll, height: 1 }} />
    </div>
  )
}

export function PermitsPage({
  embedded = false,
}: {
  /**
   * Drawn as the "Permits" section of the office Home, under its analytics
   * (19 October 2026): the whole register and every control, under a section
   * heading (anchor `#permits`) instead of the page's. The /admin/permits
   * route renders it without.
   */
  embedded?: boolean
} = {}) {
  /*
   * ── Who is reading, and how many offices they can see ────────────────────
   *
   * `application.view_any_office` is the permission that makes a reader
   * office-blind: BPLO, which issues the Mayor's Permit and coordinates every
   * other office's clearance, and the super admin, who audits. Everybody else
   * is scoped by `PermitController::scopeToReader` to the certificates their
   * own office issues — a CENRO session asking for FSICs gets an empty table,
   * not the fire office's rows.
   *
   * So the Office picker was a control with exactly one answer for five of the
   * six offices, and four fifths of the table was columns their sheets never
   * fill. The client: "yung pilian ng offices kasi kung anong permit lang sa
   * kanila yung lang dapat, bplo lang dapat may ganyan."
   *
   * The picker is therefore a BPLO-and-admin control, and a single-office
   * reader gets their own office's columns without being asked. This is a
   * screen decision only — the server already refuses the rows either way, and
   * hiding a control that cannot work is not what keeps the boundary.
   */
  const permissions = useAuth((s) => s.user?.permissions)
  const department = useAuth((s) => s.user?.department?.code)
  const [namesOpen, setNamesOpen] = useState(false)

  const readsEveryOffice = permissions?.includes('application.view_any_office') ?? false
  /*
   * ── BPLO reads every office's PERMITS, not every office's files ─────────
   *
   * [Client, 4 October 2026: "sa bplo side, bat nakikita nya lahat? dapat yung
   * permit nya lang … at mga mismong permit sa other offices, no need sa ibang
   * fields".] BPLO and the super admin both hold `application.view_any_office`,
   * so this screen treated them alike. They are not alike: the super admin
   * audits everything; BPLO issues the Mayor's Permit and needs to SEE that the
   * other offices' permits exist, not to read their sheets and uploads.
   *
   * So for BPLO: its own tab carries everything, and another office's tab is
   * the permits alone — the shared columns and the certificate, no office-sheet
   * columns, no requirements. `user.manage` is what marks the super admin.
   */
  const isSuperAdmin = permissions?.includes('user.manage') ?? false
  const bploView = readsEveryOffice && !isSuperAdmin
  // Every office holds `permit.revoke`; it gates Change status on its own certificates.
  const canChange = permissions?.includes('permit.revoke') ?? false
  const ownOffice = permitCodeForDepartment(department)

  /*
   * A link can open this page already searching — the Business Map's "Find in
   * register" does, with `?q=<permit no.>&office=all`, so the permit it names
   * is found whichever office the reader would otherwise open on. Read once,
   * as initial state; after that the controls own it.
   */
  const [params] = useSearchParams()
  const linkedQuery = params.get('q') ?? ''
  const linkedAllOffices = params.get('office') === 'all'
  /*
   * `?status=` opens the table already filtered — the dashboard's Suspended
   * Permits panel links here with `suspended` and `suspended_30` (18 October
   * 2026). Only a value the Filter menu offers is taken; anything else opens
   * the whole table, as before.
   */
  const linkedStatusParam = params.get('status')
  const linkedStatus: StatusFilter =
    STATUS_FILTERS.find((option) => option.value === linkedStatusParam)?.value ?? ''

  /*
   * A reader who sees one office is locked to it. `null` falls back to the
   * whole table, which is the safe direction: an account this map does not
   * recognise keeps the picker rather than being shown an empty screen.
   */
  const locked: OfficeCode | null = readsEveryOffice ? null : ownOffice

  const [search, setSearch] = useState(linkedQuery)
  const [query, setQuery] = useState(linkedQuery)
  const [status, setStatus] = useState<StatusFilter>(linkedStatus)
  const [retired, setRetired] = useState<RetiredFilter>('hide')
  /*
   * Table or Map. The map is BPLO's and the super admin's (the endpoint is
   * gated on the same `application.view_any_office`), so a single-office
   * reader never gets the switch.
   */
  const [mode, setMode] = useState<'table' | 'map'>('table')
  /*
   * No issued-date range. The Filter panel carried a From / To pair over
   * `issued_at` and the client took it out [1 October 2026].
   *
   * The register is already ordered by issuance, newest first, and the Sort
   * menu offers that column in both directions — so the question the pair
   * answered is one the table answers by scrolling, at the cost of two date
   * inputs that are the only typing in a menu of choices.
   *
   * `issued_from` / `issued_to` remain on the API (see PermitController), so
   * nothing server-side is lost and a reader that wants the range back needs
   * only the control.
   */
  /*
   * ── Where the picker starts ──────────────────────────────────────────────
   *
   * On the reader's OWN office when they have one, on every office when they
   * do not [client, 24 September 2026: "bplo admin office, make the office
   * permit default sa bplo, but still sa filter ganon pa rin meron all
   * offices, at yung 6 other offices and their permits"].
   *
   * That is one rule and it lands correctly on both readers who get a picker:
   *
   *   BPLO         belongs to BPLO, so it opens on the Mayor's Permit — the
   *                certificate it issues, and the work in front of it — and
   *                widens to the whole register whenever it wants.
   *   super admin  belongs to no office, so it opens on all six. There is no
   *                "own office" to open on, and defaulting it to BPLO's would
   *                be an auditor arriving pre-filtered to one office's work.
   *
   * Written as a `useState` initialiser rather than an effect: an effect would
   * render the unfiltered table first and then narrow it, which is a visible
   * flash of the whole register and a wasted request.
   */
  const [chosen, setChosen] = useState<OfficeChoice>(() => (linkedAllOffices ? '' : (ownOffice ?? '')))
  const [sort, setSort] = useState<Sort | null>(null)
  const [page, setPage] = useState(1)

  // What the table is actually showing: the reader's own office when they have
  // one, otherwise whatever the picker says.
  const choice: OfficeChoice = locked ?? chosen
  // The columns to draw. The Other offices view is the register minus the
  // Mayor's Permit, which has no sheet, so it draws the register's columns.
  const office: OfficeCode | '' = choice === OTHER_OFFICES ? '' : choice

  /*
   * Which row's certificate is being fetched, and what went wrong if it did.
   *
   * Keyed by permit id rather than a bare boolean: a shared flag would grey
   * every View button on the page, telling 24 readers their click had stalled
   * when it was somebody else's row that was loading.
   */
  const [viewing, setViewing] = useState<number | null>(null)
  const [viewError, setViewError] = useState<string | null>(null)
  /* The row whose certificate is being saved, keyed by id for the same reason. */
  const [downloading, setDownloading] = useState<number | null>(null)
  /*
   * The row whose Change status or Status history dialog is open. Whole rows,
   * so each dialog names the certificate and the business it acts on.
   */
  const [changing, setChanging] = useState<PermitRegisterRow | null>(null)
  const [historyOf, setHistoryOf] = useState<PermitRegisterRow | null>(null)

  const [pageSize, setPageSize] = useState(storedPageSize)
  function selectPageSize(next: number) {
    setPageSize(next)
    setPage(1)
    try {
      window.localStorage.setItem(PAGE_SIZE_KEY, String(next))
    } catch {
      // Private window or blocked storage: the choice lasts this visit only.
    }
  }

  const { data, loading, error, reload } = useAsync(
    () =>
      permits.register({
        q: query || undefined,
        status: status === 'suspended_30' || status === 'not_renewed_30' ? undefined : status || undefined,
        suspended_over_days: status === 'suspended_30' ? SUSPENDED_LONG_DAYS : undefined,
        not_renewed_over_days: status === 'not_renewed_30' ? NOT_RENEWED_DAYS : undefined,
        permit_type: choice === OTHER_OFFICES ? undefined : choice || undefined,
        exclude_permit_type: choice === OTHER_OFFICES ? 'BUSINESS' : undefined,
        retired,
        sort: sort?.key,
        dir: sort?.dir,
        page,
        per_page: pageSize === 0 ? ALL_ROWS : pageSize,
      }),
    [query, status, choice, retired, sort?.key, sort?.dir, page, pageSize],
  )

  // Let the admin finish typing before asking the server.
  useEffect(() => {
    const id = window.setTimeout(() => {
      setQuery(search.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(id)
  }, [search])

  /*
   * Page 9 of the whole register is not page 9 of a narrowed set, and landing
   * past the end shows an empty table that reads as "no permits here".
   */
  function selectStatus(next: StatusFilter) {
    setStatus(next)
    setPage(1)
  }

  function selectOffice(next: OfficeChoice) {
    setChosen(next)
    setPage(1)
    /*
     * A sort on a column that is about to disappear would keep ordering the
     * table by something the reader can no longer see. Choosing the Mayor's
     * Permit drops Valid until and the certificate column, both sortable, so
     * the render below clears a sort on either rather than this handler
     * guessing which columns the next office keeps.
     */
  }

  /*
   * How many things are narrowing the table.
   *
   * It colours the Filter button and it names the count in the empty state:
   * with four controls folded into one panel, "No permits" would otherwise
   * read as a fact about the register rather than about what is set inside a
   * menu the reader has closed.
   */
  const narrowed = [status !== '', query !== '', locked === null && chosen !== '', retired !== 'hide'].filter(
    Boolean,
  ).length

  /*
   * What the Sort menu shows as chosen.
   *
   * Derived from the sort STATE rather than held beside it, so the menu and
   * the column headers can never disagree — press a header and the menu
   * follows, pick from the menu and the header's arrow moves. Two sources of
   * truth for one ordering is how a screen ends up claiming to be sorted one
   * way while the rows are in another.
   *
   * `null` means no sort was asked for, which the endpoint answers as newest
   * issued first — the menu's first entry, and a true description rather than
   * a selection the page had to invent on arrival.
   */
  const permitOnly = bploView && office !== 'BUSINESS'
  const notRenewed = status === 'not_renewed_30'
  /*
   * The tracking ID is the super admin's column only [client, 5 October 2026:
   * "sa super admin gawin mong una ang Tracking ID, Business Account No.,
   * Permit No. pero sa other admin/staff offices na Business Account No.,
   * Permit No. lang meron"]. Every office, BPLO included, leads with the
   * Business Account No.
   */
  const columns = useMemo(() => {
    const base = (
      permitOnly
        ? columnsFor(office).filter(
            // The certificate type only on the mixed list the Business Map links to
            // (?office=all); on one office's tab every row is the same type.
            (c) => PERMIT_ONLY_KEYS.has(c.key) || (office === '' && c.key === 'permit_type'),
          )
        : columnsFor(office)
    ).filter((c) => isSuperAdmin || c.key !== 'tracking_id')
    return notRenewed ? withNotRenewedColumns(base) : base
  }, [office, permitOnly, isSuperAdmin, notRenewed])

  /*
   * Only the orderings whose column is on screen. BPLO's own table has no
   * Valid until (checklist item 17), and an "Expiring soonest" that reordered
   * the rows by a date nobody can see reads as a sort that did nothing — the
   * reason the BAN ordering left with the BAN column.
   */
  const sortOptions = SORT_OPTIONS.filter((o) => columns.some((c) => c.sort === o.key))

  /*
   * A sort on a column that has just left the table (BPLO switching to its own
   * office while sorted by expiry) is dropped rather than kept ordering the
   * rows by something invisible. Done while rendering, which is React's
   * pattern for state that follows other state, rather than in an effect that
   * would draw one frame of the wrong order first.
   */
  if (sort !== null && !columns.some((c) => c.sort === sort.key)) {
    setSort(null)
  }

  const sortValue = sort
    ? (sortOptions.find((o) => o.key === sort.key && o.dir === sort.dir)?.value ?? '')
    : SORT_OPTIONS[0].value

  function selectSort(value: string) {
    const picked = sortOptions.find((o) => o.value === value)
    if (!picked) return
    /*
     * The default ordering is expressed as NO sort rather than as
     * `issued_at desc`, so the request the page sends for it is the request
     * the endpoint has always answered — one fewer way for the first page to
     * differ from what the totals are counted over.
     */
    setSort(value === SORT_OPTIONS[0].value ? null : { key: picked.key, dir: picked.dir })
    setPage(1)
  }

  function toggleSort(key: PermitSort) {
    setSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: 'asc' }
      if (prev.dir === 'asc') return { key, dir: 'desc' }
      // A third press clears it, so a reader can get back to the order the
      // register itself counts in without leaving the screen.
      return null
    })
    setPage(1)
  }

  /**
   * View — open the certificate the City issued, not a screen about it.
   *
   * `/permits/{id}/pdf` already renders the full face (owner, address, line of
   * business, signature block, QR). A second detail screen built from the list
   * payload would show less and look just as authoritative, and would drift
   * from the paper the moment either renderer changed.
   */
  async function view(permit: PermitRegisterRow) {
    /*
     * The tab is opened inside the click, before any await. By the time the
     * authenticated fetch resolves the user gesture has expired and the popup
     * blocker takes the tab silently — the rule PaymentsPage works to.
     */
    const tab = window.open('', '_blank')
    setViewing(permit.id)
    setViewError(null)
    try {
      await permits.viewPdf(permit.id, tab)
    } catch (err) {
      // Close the blank tab, or the failure leaves them staring at an empty
      // window with the message on the page behind it.
      tab?.close()
      setViewError(toApiError(err).message)
    } finally {
      setViewing(null)
    }
  }

  /**
   * Download — save the same certificate as a file (client, 10 November 2026),
   * through the endpoint the owner's PDF button uses. A failure lands in the
   * View banner above the table: one place to read why a certificate would not
   * come, whichever button asked.
   */
  async function download(permit: PermitRegisterRow) {
    if (downloading === permit.id) return
    setDownloading(permit.id)
    setViewError(null)
    try {
      await permits.pdf(permit.id, `${permit.permit_number}.pdf`)
    } catch (err) {
      setViewError(toApiError(err).message)
    } finally {
      setDownloading(null)
    }
  }

  const rows = data?.data ?? []
  const total = data?.meta.total ?? 0
  const lastPage = data?.meta.last_page ?? 1

  const filterLabel = STATUS_FILTERS.find((f) => f.value === status)?.label ?? 'All'
  const officeLabel =
    choice === OTHER_OFFICES ? 'every office but BPLO' : office === '' ? 'every office' : officeOf(office)

  /** Find a permit the map pointed at: back to the table, the whole register, searched. */
  function findInRegister(permitNumber: string) {
    setMode('table')
    setChosen('')
    setStatus('')
    setRetired('include')
    setSearch(permitNumber)
    setQuery(permitNumber)
    setPage(1)
  }

  const tableScroller = useRef<HTMLDivElement>(null)

  /* The table's controls; the map carries its own, so none of these would act on it. */
  const controls =
          mode === 'map' ? undefined : (
          <span className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-2">
            {/*
              A placeholder is not an accessible name — it disappears on the
              first keystroke — so the field carries a real label, and that
              label names EVERYTHING `q` matches.

              The PLACEHOLDER no longer tries to. It read "Permit no., BAN,
              business, owner or tracking ID…", which is forty-six characters
              in a 320px box: it was clipped mid-list on the screen it was
              written for, so the reader got "…business, owner or tracki" and
              could not tell whether the sixth thing they wanted to search by
              was in the part they could not see.

              The list is still told, twice, in the two places it is wanted:
              here for a screen reader, and in the empty state — "Search
              matches the permit number, the BAN, the business name, the
              owner, the tracking ID and the permit type" — which is the
              moment a correct query looks like missing data and the only
              moment the full list changes what the reader does next.
            */}
              <label htmlFor="permits-search" className="sr-only">
                Search permits by permit number, BAN, business name, owner, tracking ID or permit type
              </label>
              <input
                id="permits-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search permits…"
                // `max-w-full` here and on the row: 320px wide, unless the
                // screen is narrower than that (it pushed a 320px phone 16px
                // sideways on every office's Home).
                className="w-80 max-w-full rounded-lg border border-input-border bg-input px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-royal"
              />
              {/*
              Sort and Filter, as the two menus the rest of the app already
              carries (Proto's SortFilter, p14). They were five controls laid
              out across the header — status pills, an office select, expiry
              pills and two date inputs — which is a filter bar rather than a
              header, and it pushed the table itself below the fold on a
              laptop.

              Everything that narrowed the table still narrows it; it narrows
              it from inside the Filter panel. The office select appears there
              only for a reader who can see more than one office, which is the
              same rule that governed it in the row.
            */}
              <SortFilter
                sort={{
                  value: sortValue,
                  options: sortOptions.map(({ value, label }) => ({ value, label })),
                  onChange: selectSort,
                }}
                filter={{
                  value: status,
                  // The not-renewed list is of Business Permits, so only for a
                  // reader who sees them: BPLO and the super admin.
                  options: STATUS_FILTERS.filter(
                    (f) => f.value !== 'not_renewed_30' || locked === null || locked === 'BUSINESS',
                  ).map(({ value, label }) => ({ value, label })),
                  onChange: (v: string) => selectStatus(v as StatusFilter),
                }}
                filterFields={[
                  // Office moved OUT of this menu to the OfficeTabs strip above the
                  // table [client, 4 October 2026: "paki labas na lang sa filter"]:
                  // it decides which columns exist, so it is the first choice made.
                  {
                    label: 'Retired businesses',
                    value: retired,
                    options: RETIRED_FILTERS,
                    onChange: (v: string) => {
                      setRetired(v as RetiredFilter)
                      setPage(1)
                    },
                  },
                ]}
              />
              {/*
              The names this office prints on its certificate [client, 3
              November 2026]. Offices only — the super admin holds no
              certificate of its own. The health office's dialog explains
              that its two names are filled from the visit.
            */}
              {department && (
                <button
                  type="button"
                  onClick={() => setNamesOpen(true)}
                  className="tap-44 rounded-full border border-line bg-white px-4 py-2 text-sm font-semibold text-ink-secondary hover:bg-canvas"
                >
                  Certificate names
                </button>
              )}
              <button
                type="button"
                onClick={reload}
                // aria-disabled, never the native attribute (AGENTS.md §6.2): a
                // disabled control leaves the tab order, so a keyboard reader
                // loses Refresh while the thing it refreshes is loading. The
                // handler needs no guard — `reload` bumps a nonce and useAsync
                // cancels the in-flight request.
                aria-disabled={loading || undefined}
                className="tap-44 rounded-full border border-line bg-white px-4 py-2 text-sm font-semibold text-ink-secondary hover:bg-canvas aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
              >
                Refresh
              </button>
            </span>
          )

  /*
   * Table or Map, for the two readers the map is for. A tab strip in the
   * style the Analytics screens use, with the selected view marked by
   * `aria-pressed` as well as fill, so the choice is not colour alone.
   * Every office gets the map now, on its own certificate [client, 4 October 2026].
   */
  const viewTabs = (
    <div role="group" aria-label="Permits view" className="flex flex-wrap gap-2">
      {(
        [
          { value: 'table', label: 'Table' },
          { value: 'map', label: 'Map' },
        ] as const
      ).map((tab) => (
        <button
          key={tab.value}
          type="button"
          aria-pressed={mode === tab.value}
          onClick={() => setMode(tab.value)}
          className={`tap-44 rounded-full border px-5 py-1.5 text-sm font-semibold transition-colors ${
            mode === tab.value
              ? 'border-royal bg-royal text-white'
              : 'border-line bg-white text-ink-secondary hover:border-royal hover:text-royal'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )

  /*
   * A region named by its heading, on its own page and on the Home alike: the
   * Home stacks the analytics dashboard above, with tables of its own, and
   * this is how a reader (or a test) finds the register among them.
   */
  return (
    <section aria-labelledby="permits-title">
      {namesOpen && <CertificateNamesDialog onClose={() => setNamesOpen(false)} />}
      {embedded ? (
        /*
         * On the Home the heading is hidden, so Table/Map and the table's
         * controls share one row (21 October 2026: "Why not just align them
         * in a single row?"). They were a row each, the tabs under the
         * search, with the space between them looking accidental.
         */
        <div id="permits" className="mb-5 flex scroll-mt-4 flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2 id="permits-title" className="sr-only">
            Permits
          </h2>
          {viewTabs}
          {controls}
        </div>
      ) : (
        <PageTitle id="permits-title" right={controls}>
          Permits
        </PageTitle>
      )}

      {!embedded && <div className="-mt-2 mb-5">{viewTabs}</div>}

      {mode === 'map' ? (
        <BusinessMapPage embedded onFindInRegister={findInRegister} />
      ) : (
        <>
          {locked === null && <OfficeTabs value={chosen} onChange={selectOffice} includeAll={!bploView} />}

          {/*
        The failure of one row's View, said once above the table rather than
        inside the row. A 403 here is almost always the office boundary
        answering — PermitController::authorizeView refuses a certificate
        issued by another office — and that sentence is worth reading in full,
        which it cannot be in a table cell.
      */}
          {viewError && (
            <p
              role="alert"
              className="mb-4 rounded-lg border border-s-red/30 bg-s-red-tint px-4 py-3 text-sm text-s-red"
            >
              {viewError}
            </p>
          )}

          {loading ? (
            <SkeletonList rows={8} />
          ) : error ? (
            <ErrorState error={error} onRetry={reload} />
          ) : rows.length === 0 ? (
        <EmptyState
          icon={FileTextIcon}
          /*
           * The status word only belongs in the title when a status was
           * CHOSEN. It read "No all permits" whenever anything else emptied
           * the table, because the neutral status is labelled "All" and the
           * title interpolated it regardless — a sentence that is not English
           * and, worse, names the one control that was not responsible.
           */
          title={
            query
              ? 'No permits match your search'
              : notRenewed
                ? `No permits not renewed over ${NOT_RENEWED_DAYS} days`
                : status
                  ? `No ${filterLabel.toLowerCase()} permits`
                  : narrowed > 0
                    ? 'No permits match these filters'
                    : 'No permits yet'
          }
          description={
            query
              ? 'Search matches the permit number, the BAN, the business name, the owner, the tracking ID and the permit type. Try another spelling.'
              : narrowed > 0
                ? /*
                   * Four controls live inside a panel the reader has closed,
                   * so an empty table would otherwise read as a fact about the
                   * register. The count says how many are set and where they
                   * are, which is the whole of what a reader needs to undo
                   * them.
                   */
                  `${narrowed} filter${narrowed === 1 ? ' is' : 's are'} narrowing this. Open Filter above to change ${narrowed === 1 ? 'it' : 'them'}.`
                : 'Permits appear here as offices approve filings and issue certificates.'
          }
        />
      ) : (
        // overflow-clip, not -hidden: a hidden overflow is a scroll box of
        // its own, and the pinned scrollbar below would stick to the card
        // instead of to the window.
        <ProtoCard className="overflow-clip rounded-xl">
          {/*
            The table is wider than the screen by design, so the scroller is
            focusable and labelled: a region that scrolls but cannot be reached
            by keyboard hides every column past the fold from a reader who does
            not use a mouse. `tabIndex={0}` on a scroll container is the one
            case where that is correct rather than a stray tab stop.

            Its own scrollbar is hidden: FloatingScrollbar below stands in
            for it, pinned to the bottom of the window. The first column stays
            put while the rest scrolls sideways.
          */}
          <div
            ref={tableScroller}
            style={{ scrollbarWidth: 'none' }}
            className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-royal"
            tabIndex={0}
            role="region"
            aria-label={`Issued permits for ${officeLabel}, scrolls sideways`}
          >
            <table className={`${permitOnly ? "w-full" : "w-max"} text-left text-sm`}>
              <thead>
                <tr className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  {/*
                    Actions first, and pinned with the BAN beside it, so both
                    stay put while the rest scrolls sideways (3 November 2026:
                    "put the actions column in the first column … where it does
                    not move when the scroll bar is being moved"). A fixed width,
                    because the BAN's pinned offset is that width. From `md`
                    up only; see `ACTIONS_PIN` for why a phone pins the BAN
                    alone.
                  */}
                  <th scope="col" className={`${ACTIONS_CELL} ${ACTIONS_PIN} z-10 whitespace-nowrap bg-[#e8edf5] px-2.5 py-2`}>
                    Actions
                  </th>
                  {columns.map((column) => {
                    const active = sort !== null && column.sort === sort.key
                    return (
                      <th
                        key={column.key}
                        scope="col"
                        // The sort state belongs on the column: a screen reader
                        // announces `aria-sort` and cannot read a glyph. An
                        // unsortable column says nothing rather than "none",
                        // which would claim it could be sorted.
                        aria-sort={
                          column.sort === undefined
                            ? undefined
                            : active
                              ? sort.dir === 'asc'
                                ? 'ascending'
                                : 'descending'
                              : 'none'
                        }
                        // The permit-only view lets a long heading take two lines
                        // ("Business Account No.") so the certificate stays on screen.
                        className={[
                          // Solid, not the canvas at half strength: rows scroll under it.
                          'bg-[#e8edf5]',
                          column.key === columns[0]?.key ? `sticky ${AFTER_ACTIONS} z-10 ${PIN_EDGE} ${LEAD_NARROW}` : '',
                          permitOnly ? 'px-3 py-2 align-bottom' : 'whitespace-nowrap px-3 py-2',
                        ].join(' ')}
                      >
                        {column.sort === undefined ? (
                          /*
                            Plain text, not a button. The server orders through
                            a whitelist of nine columns and an office-sheet
                            answer lives in a JSON blob no index reaches, so a
                            pressable header here would do nothing.
                          */
                              <span>{column.label}</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => toggleSort(column.sort as PermitSort)}
                                className="tap-44 inline-flex items-center gap-1 rounded uppercase tracking-wider hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-royal"
                              >
                                {column.label}
                                <span aria-hidden="true" className={active ? 'text-royal' : 'opacity-40'}>
                                  {active ? (sort.dir === 'asc' ? '▲' : '▼') : '⇅'}
                                </span>
                              </button>
                            )}
                            {/*
                          Which office's form this column comes from. Only
                          drawn with every office in view: once an office is
                          chosen, repeating its name on nine headings is noise,
                          and the table already says whose it is above.
                        */}
                            {column.office && office === '' && (
                              <span className="mt-0.5 block text-[10px] font-medium normal-case tracking-normal text-royal">
                                {officeOf(column.office)} form
                              </span>
                            )}
                          </th>
                        )
                      })}
                      {/*
                    The actions column has no heading text a reader needs, but
                    it cannot be an empty `<th>`: a column header with no
                    accessible name is announced as blank. The word is there and
                    hidden.
                  */}
                      {/*
                    ── The office's uploads, then the permit itself, last ──────

                    [Client, 4 October 2026: "lahat ng requirements na pinasa,
                    inupload lahat makikita rin dapat doon … tas pang last ang
                    mismong permit nya".] The row now reads in the order the
                    filing happened: who and what (shared columns), what the
                    office's own sheet asked, what was uploaded for it, and
                    finally the certificate it produced.

                    The last heading is visible now. It was a hidden "Actions",
                    which named the buttons rather than the thing they open.
                  */}
                  {!permitOnly && (
                    <th scope="col" className="whitespace-nowrap bg-[#e8edf5] px-3 py-2">
                      Requirements Submitted
                    </th>
                  )}
                  <th scope="col" className="whitespace-nowrap bg-[#e8edf5] px-3 py-2 text-right">
                    Permit
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((permit) => (
                  <tr key={permit.id} className="border-t border-line align-top">
                    {/*
                      ── Actions: Change status and Status history ──────────

                      Change status for the office that issued this permit, and
                      nobody else; Status history for every reader of the row.
                      The permit number rides in each accessible name, as on View.
                      Stacked, to keep the pinned column narrow.
                    */}
                    <td className={`${ACTIONS_CELL} ${ACTIONS_PIN} z-[1] bg-white px-2.5 py-2`}>
                      <div className="flex flex-col gap-1.5">
                        {mayChangeStatus(permit, canChange, ownOffice, isSuperAdmin) && (
                          <button
                            type="button"
                            onClick={() => setChanging(permit)}
                            aria-label={`Change status of ${permit.permit_number}`}
                            className={`whitespace-nowrap rounded-full bg-royal px-3 py-1 text-xs font-semibold text-white hover:bg-royal/90 ${TAP_NARROW}`}
                          >
                            Change status
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setHistoryOf(permit)}
                          aria-label={`Status history of ${permit.permit_number}`}
                          className={`whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-semibold text-ink-secondary hover:border-ink hover:text-ink ${TAP_NARROW}`}
                        >
                          Status history
                        </button>
                      </div>
                    </td>
                    {columns.map((column) => {
                      const text = cellFor(permit, column)
                      return (
                        <td
                          key={column.key}
                          className={[
                            // The permit-only view fits the card: names may wrap there rather than
                            // push the certificate column off the edge.
                            permitOnly && (column.key === 'business' || column.key === 'owner_name') ? 'px-3 py-2' : 'whitespace-nowrap px-3 py-2',
                            column.tnum ? 'tnum' : '',
                            // The lead identifier carries the row, so it is
                            // the one drawn in full ink.
                            column.key === columns[0]?.key ? `sticky ${AFTER_ACTIONS} z-[1] ${PIN_EDGE} bg-white font-bold text-ink` : 'text-ink-secondary',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        >
                          {column.key === 'status' ? (
                            /*
                              The chip is tinted AND worded — "Never Color
                              Alone" (DESIGN.md). The label comes from the
                              server so the browser never has to name a status
                              it has not been taught, which is how a `revoked`
                              row would otherwise render as a blank pill.
                            */
                                <StatusChip tone={STATUS_TONES[permit.status] ?? 'tint-gray'}>
                                  {permit.status_label}
                                </StatusChip>
                              ) : column.key === 'owner_name' && permit.business?.owner_user_id && text ? (
                                /*
                              The owner opens onto their profile [client, 20
                              October 2026]. The name printed on the permit,
                              linked to the account that holds the business.
                            */
                                <Link
                                  to={ownerProfilePath(permit.business.owner_user_id)}
                                  aria-label={`${text}, view owner profile`}
                                  className="tap-44 font-semibold text-royal underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-royal"
                                >
                                  {text}
                                </Link>
                              ) : (
                                text
                              )}
                            </td>
                          )
                        })}
                        {/*
                      Each upload with its own View and Download, through
                      DocumentActions — the endpoint is authenticated, so a bare
                      link would fetch the login page. Named by what the document
                      IS, not its filename, so a screen reader hears "Barangay
                      Business Clearance" rather than "scan_003.pdf".
                    */}
                        {/*
                      Collapsed to a count until asked. Listed in full, three
                      uploads with their View/Download buttons made one row
                      ~250px tall and pushed the rest of the register down a
                      screen — the table stopped being something you run your
                      eye down. The count says there IS something; the toggle
                      shows it.
                    */}
                    {!permitOnly && (
                      <td className="px-3 py-2">
                        <UploadsCell permit={permit} />
                      </td>
                    )}
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {/* Side by side: two one-word pills sit narrower than a stack is tall. */}
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => view(permit)}
                          /*
                           * Twenty-five buttons reading "View" are twenty-five
                           * identical stops for a screen reader (AGENTS.md §6.2),
                           * so the permit number goes in the accessible name and
                           * the visible label stays one word.
                           */
                          aria-label={`View certificate ${permit.permit_number}`}
                          aria-disabled={viewing === permit.id || undefined}
                          className={`rounded-full border border-royal px-3 py-1 text-xs font-semibold text-royal hover:bg-royal hover:text-white aria-disabled:cursor-wait aria-disabled:opacity-50 ${TAP_NARROW}`}
                        >
                          {viewing === permit.id ? 'Opening…' : 'View'}
                        </button>
                        <button
                          type="button"
                          onClick={() => download(permit)}
                          // `aria-disabled`, never `disabled`: a disabled button
                          // leaves the tab order mid-download. The guard in
                          // `download` stops the second press instead.
                          aria-label={`Download certificate ${permit.permit_number}`}
                          aria-disabled={downloading === permit.id || undefined}
                          className={`rounded-full border border-royal px-3 py-1 text-xs font-semibold text-royal hover:bg-royal hover:text-white aria-disabled:cursor-wait aria-disabled:opacity-50 ${TAP_NARROW}`}
                        >
                          {downloading === permit.id ? 'Preparing…' : 'Download'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <FloatingScrollbar target={tableScroller} />

              {changing !== null && (
                <ChangeStatusDialog permit={changing} onClose={() => setChanging(null)} onChanged={reload} />
              )}
              {historyOf !== null && <StatusHistoryDialog permit={historyOf} onClose={() => setHistoryOf(null)} />}

              <div className="flex items-center justify-between gap-4 border-t border-line px-5 py-3.5">
                <div>
                  {/*
                Both numbers named (AGENTS.md §6.4). "Showing 25" says nothing;
                "25 of 2,182 active permits" says what the pager is moving
                through.
              */}
              <p role="status" aria-live="polite" className="text-sm text-ink-muted">
                Showing {rows.length.toLocaleString()} of {total.toLocaleString()}{' '}
                {status ? `${filterLabel.toLowerCase()} permits` : 'issued permits'}
                {choice === OTHER_OFFICES
                  ? ' issued by every office but BPLO'
                  : office !== '' && ` issued by ${officeOf(office)}`}
                {retired === 'only' && ' held by retired businesses'}
                {query && ' matching your search'}
              </p>
              {/* The line under the count (order, retired hidden) went on 3 November 2026 at the client's word. */}
            </div>
            <div className="flex items-center gap-1.5">
              <label htmlFor="permits-page-size" className="text-xs text-ink-muted">
                Show
              </label>
              <select
                id="permits-page-size"
                value={pageSize}
                onChange={(e) => selectPageSize(Number(e.target.value))}
                className="mr-3 rounded-md border border-line bg-white px-2 py-1 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-royal"
              >
                {PAGE_SIZES.map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? 'All' : n}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label="Previous page"
                // aria-disabled, never the native attribute: the pager must
                // stay in the tab order at either end of the register so a
                // keyboard reader is told they have reached one rather than
                // losing the control.
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-disabled={page <= 1 || loading || undefined}
                className="tap-44 flex h-7 w-7 items-center justify-center rounded-md border border-line text-sm text-ink-secondary hover:bg-canvas aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
              >
                ‹
              </button>
              <span className="text-xs text-ink-muted">
                Page {page.toLocaleString()} of {lastPage.toLocaleString()}
              </span>
              <button
                type="button"
                aria-label="Next page"
                onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
                aria-disabled={page >= lastPage || loading || undefined}
                className="tap-44 flex h-7 w-7 items-center justify-center rounded-md border border-line text-sm text-ink-secondary hover:bg-canvas aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
              >
                ›
              </button>
            </div>
          </div>
        </ProtoCard>
      )}
      </>
      )}
    </section>
  )
}
