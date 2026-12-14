import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeftIcon,
  CheckCircleFilledIcon,
  ChevronDownIcon,
  DownloadIcon,
  EyeIcon,
  LockIcon,
} from '../../components/icons'
import { DocumentActions } from '../../components/DocumentActions'
import { InspectionDecisionPanel } from '../../components/InspectionDecision'
import { MapPicker } from '../../components/MapPicker'
import { ErrorState, Skeleton } from '../../components/ui/primitives'
import { TaxOrderBreakdown } from '../../components/TaxOrderBreakdown'
import { FieldLabel, FilterPills, PageTitle, ProtoModal, inputCls } from '../../components/ui/Proto'
import { portalPath, toApiError } from '../../lib/api'
import {
  formatBytes,
  formatDate,
  formatDateTime,
  formatMoney,
  formatVersionDate,
  lineOfBusinessText,
} from '../../lib/format'
import { nextInspectionLabel, permitExpires } from '../../lib/permitTerm'
/*
 * The wizard's own function for item 2's heading, so the sheet reads back
 * the question that was actually put — a cooperative is asked for its CDA
 * number, not for "DTI / SEC / CDA".
 */
import {
  GENDERS,
  ORGANIZATION_FORMS,
  genderLabel,
  registrationNumberLabel,
  scalarFieldRule,
} from '../../lib/fieldRules'
import {
  OFFICE_FORM_INTERNAL_KEYS,
  officeFormFieldLabel,
  officeFormFieldRank,
  officeFormMeta,
  CorrectionAnswer,
  type OfficeFormCode,
} from '../applicant/OfficeFormStep'
import { OPERATION_LABELS } from '../applicant/formLabels'
import { MAIN_FORM_RETURN_TARGETS, mainFormTargetLabel } from '../../lib/returnTargets'
import {
  TONE_CLASSES,
  TONE_ICONS,
  clearanceStatusMeta,
  filingStatusMeta,
  isGatheringOtherPermits,
  otherPermitProgress,
} from '../../lib/status'
import { ReturnHistory, ReturnedFieldNote } from '../../components/ReturnHistory'
import { useReturnHistory, type ReturnRound } from '../../lib/returnHistory'
import {
  businessPermitFormCode,
  downloadBusinessPermitForm,
  downloadOfficeSheet,
  printableOfficeSheets,
} from '../../lib/applicationForms'
import { FilingSearch } from './FilingSearch'
import {
  LOCKED_TOOLTIP,
  fetchOfficerEditRules,
  saveSheetCorrection,

} from './reviewSupport'
import {
  admin,
  applications,
  assignments,
  officeForms as officeFormsApi,
  permits,
  reference,
} from '../../lib/resources'
import { useAsync } from '../../lib/useAsync'
import { zoneLabel } from '../../lib/zoningNames'
import { useAuth } from '../../stores/auth'
import type {
  AdminUser,
  AppDocument,
  Application,
  ApplicationCorrection,
  ClearanceCorrection,
  FeeProfile,
  OfficeFormRequirement,
  Permit,
} from '../../lib/types'

/*
 * Admin Review sheet (PDF p56, p67–p76): the officer reads the application as
 * the submitted BPLO form — documents, consent note, tan FOR OFFICE USE ONLY
 * box — with remark bubbles floating on the right.
 *
 * The screen has two modes (tester checklist item 54). It opens in View: a
 * record of what the applicant filed, as text in a four-column grid, with
 * nothing on it that can be typed into (client, 19 October 2026: the whole
 * form in "2-3 page ups/downs"). Edit turns on the decision buttons and the
 * answers this seat may correct, in three groups the API defines and enforces
 * (`App\Support\OfficerEditRules`, served at /reference/officer-edit-rules):
 * the office's own entries freely, clerical slips on the office's own form
 * with a reason, and everything the applicant declared locked — shown with a
 * lock, changed only through Return.
 *
 * The applicant's filed sheet — sections A–E — is behind a disclosure and
 * starts CLOSED. That is the THIRD position this file has held on that sheet;
 * the reasoning is written out in full at the disclosure itself (search
 * `application-as-filed`). Read it before moving the sheet a fourth time.
 */

/** The assignment detail embeds the FULL business (address, lines) — the list types understate it. */
interface ReviewBusiness {
  name?: string
  trade_name?: string | null
  /*
   * ── Five facts the API already sent and this page never drew ─────────────
   *
   * `registration_type` (which of DTI/SEC/CDA the number belongs to), the
   * named owner, their gender, and the business's own mobile and e-mail. All
   * five are on BusinessResource and all five were absent from the sheet, so
   * an officer giving the initial approval could not see whose business it
   * was, or reach them, without leaving the page.
   */
  registration_type?: string | null
  owner?: {
    surname?: string | null
    given_name?: string | null
    middle_name?: string | null
    suffix?: string | null
    gender?: string | null
  } | null
  registration_number?: string | null
  tin?: string | null
  ban?: string | null
  /*
   * BPLO item B6. Served by BusinessResource and drawn nowhere: the sheet
   * showed the per-line "Capitalization" the wizard stopped asking for, and
   * the one figure the paper does ask for was missing.
   */
  capital_investment?: string | number | null
  address?: {
    line1?: string | null
    line2?: string | null
    /*
     * BPLO item 5's two boxes, which this page reads in preference to
     * splitting `line1` apart with a regex. Optional because filings made
     * before 16 September 2026 carry only the combined value — see the note
     * where they are rendered.
     */
    house_bldg_no?: string | null
    street?: string | null
    /*
     * Block, Lot and the lot's area. Optional on the form and optional
     * here, but they were MISSING here rather than optional: the API has
     * sent all three the whole time and `lib/types` Address declares them,
     * so the sheet could not draw three answers every applicant is asked
     * for, and nothing failed to say so.
     */
    block?: string | null
    lot?: string | null
    lot_area_sqm?: number | string | null
    city?: string | null
    province?: string | null
    postal_code?: string | null
    telephone?: string | null
    website?: string | null
    /* BPLO items A7 and A8 — the BUSINESS's own, not the account holder's. */
    mobile_number?: string | null
    email?: string | null
    /* The pin CPDD rules the locational clearance from. */
    latitude?: number | null
    longitude?: number | null
    /* The id, not only the name: a save has to send the barangay back. */
    barangay?: { id?: number; name?: string } | null
  } | null
  /* BPLO items B6, A13-A15 and B8/B7. Optional throughout: every business filed
   * before the wizard asked these carries null, and a sole proprietorship
   * carries null for the president block by design. */
  economic_organization?: string | null
  economic_organization_others?: string | null
  president_officer_name?: string | null
  citizenship?: string | null
  capital_participation_filipino?: string | null
  has_tax_incentives?: boolean | null
  /*
   * The premises and the emergency contact — Section B on the paper.
   *
   * `BusinessResource` has sent all seven of these since it was written; this
   * type simply never declared them, so nothing on the sheet could print them
   * and the type checker agreed there was nothing to print. Every field is
   * optional for the same reason as the block above: a business filed before
   * the wizard asked carries null, and an owned premises carries null for the
   * whole lessor group by design.
   */
  is_rented?: boolean | null
  lessor_name?: string | null
  lessor_address?: string | null
  lessor_contact?: string | null
  monthly_rental?: string | null
  emergency_contact_name?: string | null
  emergency_contact_number?: string | null
  lines?: {
    id: number
    psic_code: { id?: number; code: string; title: string } | null
    capitalization: string | null
    /* Carried through a save untouched — see `saveFields`. */
    line_of_business?: string | null
    products_services?: string | null
  }[]
}

const TYPE_TITLES: Record<string, string> = {
  new: 'New',
  renewal: 'Renewal of',
  amendment: 'Amendment of',
}

/*
 * Issuance dates the applicant can never know: the office that issued the
 * document records them here during review, and they save straight back into
 * that permit type's office form.
 *
 * `kind: 'text'` since 10 November 2026, for OBO's "Others (specify)" on NBC
 * Form B-13's Documents Submitted — moved off the owner's sheet to the office
 * (client). Every key here must be in OfficerEditRules::SHEET_OFFICE_USE, or
 * the API drops it from the owner's save but refuses nothing to the office.
 */
const OFFICER_DATE_FIELDS: Record<
  string,
  { key: string; label: string; printed?: string; kind?: 'date' | 'text' }[]
> = {
  OCCUPANCY: [
    /*
     * `printed`: the certificate carries this date, so a blank is a blank on
     * the issued Certificate of Occupancy — "BUILDING PERMIT NO. … ISSUED ON
     * …" [client, 3 November 2026, on OP-2026-000007]. Said on the field
     * until it is recorded.
     */
    {
      key: 'building_permit_date',
      label: 'Building Permit Date Issued',
      printed: 'The Certificate of Occupancy prints this beside the Building Permit No.',
    },
    { key: 'fsec_date', label: 'FSEC Date Issued' },
    {
      key: 'completion_other_document',
      label: 'Other document submitted (specify)',
      kind: 'text',
    },
  ],
}

/** Today as a local-timezone YYYY-MM-DD string (input[type=date] max). */
function todayISO(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** View / Edit, the two ways of being on this screen (checklist item 54). */
type ReviewMode = 'view' | 'edit'

/** The five clearances BPLO ticks from on a new filing, in the client's words (5 October 2026). */
const OTHER_PERMIT_CHOICES: [code: string, label: string][] = [
  ['SANITARY', 'Sanitary Permit'],
  ['FSIC', 'Fire Safety Inspection Certificate'],
  ['ZONING', 'Zoning / Locational Clearance'],
  ['OCCUPANCY', 'Occupancy Permit'],
  ['CEC', 'City Environmental Certificate'],
]

const MODE_OPTIONS: { value: ReviewMode; label: string }[] = [
  { value: 'view', label: 'View' },
  { value: 'edit', label: 'Edit' },
]

/**
 * A filed answer, as TEXT — the fourth shape this has had, and why.
 *
 * It was the applicant’s input box, then a record box that kept the box
 * (27 September 2026: bare ruled lines were tried and the client called
 * them *"MUCH WORSE"* — loose text under a heading did not read as a value).
 *
 * Client, 19 October 2026: *"view the WHOLE FORM in just 2-3 page ups/downs"*
 * and *"whenever something is in radio box/checkbox or other formats, just
 * display the answer in text form so that a HUGE space is saved."* So the
 * box goes, and what made the box necessary is answered another way: a small
 * muted label over a medium-weight value, four to a row in the same grid the
 * owner’s section A uses (`SHEET_GRID`: 4 wide, 2 on a tablet, 1 on a phone).
 * The weight, not a border, is what says "this is the answer". An empty
 * answer prints "—".
 *
 * Rows the paper groups are kept with `sm:col-start-1` on the field that
 * opens a row, where the old flex layout used a full-width spacer
 * (`RowBreak`); in a grid an empty row still costs a gap, a column start
 * costs nothing.
 *
 * What does NOT change is the content or its order: the officer reads this
 * beside MCG-BPLO-FO-001, so the item numbers and sequence stay as they are.
 */
const SHEET_GRID = 'grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4'

/*
 * Twelve columns, for a section whose answers differ in length (20 October
 * 2026). Client: "you don't have to make everything of the same sizes because
 * SOME ANSWERS ARE EXPECTED TO BE LONG, WHILE SOME ANSWERS ARE SHORT." Each
 * Field takes a span sized by its answer: a suffix one, a TIN two, a business
 * name four. gap-x-4 because twelve tracks at the sheet's 24px gutter leave a
 * suffix box narrower than its own label.
 */
const SHEET_GRID_12 = 'grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-12'

/**
 * A span for an answer this page does not know in advance: an office sheet's,
 * whose keys differ per office. Measured on the answer itself, so a count gets
 * a sixth and an address half the row, on every office's sheet alike.
 */
function spanForAnswer(text: string): string {
  const n = text.length
  if (n <= 8) return 'lg:col-span-2'
  if (n <= 22) return 'lg:col-span-3'
  if (n <= 40) return 'lg:col-span-4'
  if (n <= 80) return 'lg:col-span-6'
  return 'lg:col-span-12'
}

/** Spans on SHEET_GRID_12, by how long the answer runs. */
const SPAN = {
  xs: 'lg:col-span-1',
  sm: 'lg:col-span-2',
  md: 'lg:col-span-3',
  lg: 'lg:col-span-4',
  xl: 'lg:col-span-6',
} as const
const officeInput =
  'w-full rounded-md border border-dashed border-officeuse-border bg-white/70 px-3 py-1.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-officeuse-border'

function CloudIcon() {
  return (
    <svg width="26" height="18" viewBox="0 0 26 18" fill="none" aria-hidden="true">
      <path
        d="M20.8 7.1A7 7 0 0 0 7.2 5.6 5.5 5.5 0 0 0 6 16.5h14a4.8 4.8 0 0 0 .8-9.4Z"
        fill="#2b4fd8"
      />
      <path
        d="m9.5 10.5 2.4 2.4 4.6-4.6"
        stroke="#fff"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function PencilIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function FileGlyph({ className = 'text-royal' }: { className?: string }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path d="M14 3v5h5" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  )
}

/** Royal square section letter + bold label (p67 "A · Business Information & Registration"). */
function SectionHeading({ letter, children }: { letter: string; children: ReactNode }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <span className="flex h-5 w-5 items-center justify-center rounded bg-royal text-[11px] font-bold text-white">
        {letter}
      </span>
      <h2 className="text-sm font-bold text-ink">{children}</h2>
    </div>
  )
}

/** Royal tick sub-section label (p67 "Main Office Address"). */
function SubHeading({ children }: { children: ReactNode }) {
  return (
    <div className="mb-1.5 mt-3 flex items-center gap-2">
      <span className="h-3.5 w-1 rounded-full bg-royal" aria-hidden="true" />
      <h3 className="text-xs font-bold uppercase tracking-wide text-ink-secondary">{children}</h3>
    </div>
  )
}

/**
 * Every correction on this filing, by target code, newest first.
 *
 * A context because `Field` is mounted about forty times on this sheet and
 * only eighteen of those are correctable — passing the list to all of them to
 * serve eighteen would put a prop on twenty-two boxes that can never use it.
 *
 * Empty by default, so a `Field` outside the sheet (or on a filing that was
 * never returned) renders exactly as it always has.
 */
const FieldCorrections = createContext<Map<string, ApplicationCorrection[]>>(new Map())

/**
 * Every return round on this filing (client, 19 October 2026: *"When a
 * returned application was complied, the remark should not be removed."*).
 * A context for the same reason as `FieldCorrections`: each answer and each
 * document row prints its own one-line `ReturnedFieldNote` under it, and the
 * rounds are fetched once for the page by `useReturnHistory`.
 */
const ReturnRounds = createContext<ReturnRound[]>([])

/**
 * What a field was before the applicant corrected it.
 *
 * ── Uniform with Section C, and the one place it differs ────────────────────
 *
 * Client, 29 September 2026: *"Do you think it is good showing it too, just
 * like with the documentary requirements? Please be consistent and uniform
 * with the other fields as well."*
 *
 * Same badge, same wording, same fold as a re-uploaded document. The
 * difference is that the immediately previous VALUE is shown inline rather
 * than hidden: an earlier copy of a document is a file with two buttons and
 * earns a fold, while "was 111111" fits on the line, and charging a click for
 * it would be hiding the answer to the question the badge just raised.
 *
 * Only a third value onwards folds — the case a filing returned twice about
 * one field produces, which is exactly what the client's own filing did.
 */
function FieldHistory({ history, label }: { history: ApplicationCorrection[]; label: string }) {
  const [showOlder, setShowOlder] = useState(false)

  /* Newest first, so [0] is the value this one replaced. */
  const previous = history[0]
  const older = history.slice(1)
  const olderId = `field-history-${history[0]?.target ?? ''}`.replace(/[^\w-]/g, '-')

  /* An emptied field is an answer too, and "was" with nothing after it is not. */
  const shown = (text: string | null) => {
    const trimmed = (text ?? '').trim()

    return trimmed === '' ? 'blank' : trimmed
  }

  return (
    <div className="mt-1 text-xs text-ink-muted">
      {/*
        One line: the value it replaced, when, and the way to the rest.
        It read `was 11111 · corrected September 29, 2026` over a second
        line, with the fold repeating the field's whole name on a third
        and fourth — for one change to one box.
      */}
      <span>
        was <span className="line-through">{shown(previous.old_value)}</span>
        {previous.at && <> · {formatVersionDate(previous.at)}</>}
      </span>
      {older.length > 0 && (
        <>
          {' · '}
          {/*
            The long name lives in `aria-label`, not on screen. A screen
            reader hearing "1 earlier" on six fields cannot tell them
            apart, which is why the name was in the visible text; it only
            ever needed to be in the accessible one.

            A button with aria-expanded, never <details>:
            web/e2e/inspection-review.spec.ts asserts this page has none.
          */}
          <button
            type="button"
            onClick={() => setShowOlder((open) => !open)}
            aria-expanded={showOlder}
            aria-controls={olderId}
            aria-label={`${showOlder ? 'Hide' : 'Show'} the ${older.length} earlier ${
              older.length === 1 ? 'value' : 'values'
            } of ${label}`}
            className="rounded font-semibold text-royal hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-royal"
          >
            {older.length} earlier
          </button>
        </>
      )}
      <ul id={olderId} hidden={!showOlder} className="mt-0.5 space-y-0.5">
        {older.map((c, i) => (
          <li key={i}>
            was <span className="line-through">{shown(c.old_value)}</span>
            {c.at && <> · {formatVersionDate(c.at)}</>}
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Section B items 1 to 4, one line per paper item.
 *
 * The paper asks four questions and the form draws six boxes: item 2 is
 * Total / Male / Female, item 4 Motorized / Other. They were drawn as boxes
 * inside a bordered box, the form's own shape; since 19 October 2026 the
 * client asked for answers as text to save space, so a split item reads as
 * one line — "12 total · 7 male · 5 female" — under the item's own label.
 *
 * Partitioned on the number the label already carries — the same number
 * `orderedFeeFacts` sorts on — rather than on a list of which items are
 * grouped. If the fee profile ever splits another item, it joins itself.
 */
function compactFeeFacts(
  facts: { label: string; value: string }[],
): { label: string; value: string }[] {
  const groups: { number: string | null; stem: string; parts: string[]; single: { label: string; value: string } }[] = []
  for (const fact of facts) {
    const number = /^(\d+)\./.exec(fact.label)?.[1] ?? null
    const [head, tail] = fact.label.split(' — ')
    const isTotal = /^\d+\.\s*Total\s/.test(head)
    const stem = head.replace(/^(\d+\.\s*)Total\s+/, '$1')
    const part = `${fact.value} ${tail ? tail.toLowerCase() : isTotal ? 'total' : ''}`.trim()
    const last = groups[groups.length - 1]
    if (number !== null && last && last.number === number) {
      last.parts.push(part)
    } else {
      groups.push({ number, stem, parts: [part], single: fact })
    }
  }

  return groups.map((g) =>
    g.parts.length === 1 ? g.single : { label: g.stem, value: g.parts.join(' · ') },
  )
}
/**
 * The answers the API writes over whatever the sheet holds, per sheet.
 *
 * Mirrors `OfficeFormAnswers::derive`, whose result is `$derived + $formData`:
 * these keys always win, so a value typed into one is thrown away on the next
 * read. The officer's review grid offered every key as "Correct …" in Edit
 * mode, derived ones included — CENRO was handed "Denr Basis" and "Denr Pco"
 * to correct, and a correction would have saved and silently reverted
 * (tester, 5 October 2026). Shown, never offered for correction or return.
 *
 * Only the keys derive() writes UNCONDITIONALLY. ZONING's floor area is
 * derived only when the fee profile holds a number, so it stays correctable;
 * listing it would lock an answer the applicant typed. The storey count and
 * the owner's address come by the sheet's `locked_answers` marker instead
 * (see officeFormKeyIsDerived). Change this with derive(). Kept here rather
 * than beside OFFICE_FORM_INTERNAL_KEYS because this screen is its only
 * reader.
 */
const OFFICE_FORM_DERIVED_KEYS: Record<OfficeFormCode, readonly string[]> = {
  ZONING: ['application_date', 'application_type', 'site_is_rented'],
  SANITARY: [
    'application_date',
    'application_type',
    'workers_requiring_health_certs',
    'employees_male',
    'employees_female',
    'employees_total',
    'total_floor_area_sqm',
  ],
  CEC: [
    'application_date',
    'application_type',
    'denr_reason',
    'denr_basis',
    'denr_certificate',
    'denr_permits',
    'denr_pco',
    'denr_remarks',
  ],
  FSIC: ['application_date', 'certificate_applied_for'],
  // Date of Completion is set by derive() since 6 October 2026, never typed;
  // Documents Submitted is ticked from the uploads since 10 November 2026.
  OCCUPANCY: ['application_date', 'completion_date', 'completion_documents'],
}

/**
 * Does the API write this answer itself, so nobody may correct it?
 *
 * Also the CONDITIONAL ones, by the sheet's own `locked_answers` marker
 * (client, 10 November 2026: storeys from Business Operation, the owner's
 * address and ZIP from the account). Listed there only when derive() filled
 * them on this read, so a typed answer stays correctable.
 */
function officeFormKeyIsDerived(code: string, key: string, data?: Record<string, unknown> | null): boolean {
  const locked = typeof data?.locked_answers === 'string' ? data.locked_answers.split(',') : []
  return (OFFICE_FORM_DERIVED_KEYS[code as OfficeFormCode]?.includes(key) ?? false) || locked.includes(key)
}

/** One answer the applicant submitted, presented as a record, never a control. */
/**
 * The officer's unsaved edits, and the rules they are held to.
 *
 * A context rather than props, for the same reason `FieldCorrections` is
 * one: the boxes are sixty deep in a tree that would otherwise carry a
 * setter through every container between here and them.
 *
 * ── Keyed by the payload path, not by the return target ─────────────────
 *
 * The obvious key was the `form:` code each box already declares for the
 * Return picker — nothing new to thread through sixty call sites. It is
 * wrong twice. SIX boxes share `form:address` (House/Bldg No., Street,
 * Block, Lot, Lot Area, Landmark), because a return points at "the
 * address" as one thing — so typing in Street would have written Block.
 * And a box DISPLAYS a formatted answer: item 1 shows "Sole
 * Proprietorship", item 14 "Male", item 17 "100%", none of which is what
 * the column holds.
 *
 * So the key is the path the API takes — `tin`, `address.street`,
 * `owner.gender` — and the buffer is the shape of the request, which
 * makes Save a fold rather than a translation. Null means the sheet is
 * not in edit mode and every box renders as a record.
 */
const FieldEdits = createContext<{
  values: Record<string, string>
  errors: Record<string, string>
  set: (key: string, value: string) => void
  /**
   * May THIS seat change this answer here? The three groups
   * (`OfficerEditRules` on the API, served at /reference/officer-edit-rules):
   * on the business permit form only BPLO, and only the clerical paths.
   * Everything else shows its value with a lock.
   */
  mayEdit: (key: string) => boolean
  /** What a locked answer says when hovered — and to a screen reader. */
  lockTip: string
} | null>(null)

/** What a box offers when the sheet is being edited. */
type FieldControl =
  | { kind: 'text' }
  | { kind: 'radio'; options: { value: string; label: string }[] }
  | { kind: 'select'; options: { value: string; label: string }[] }

/** What a box hands `Field` to become editable. */
interface FieldEdit {
  /** The path the API takes, e.g. `tin` or `address.street`. */
  key: string
  /** The RAW answer, where the box displays a formatted one. */
  value?: string
  control?: FieldControl
}

/** Yes and No, as a pair of chips — the shape the form asks them in. */
const YES_NO: { value: string; label: string }[] = [
  { value: '1', label: 'Yes' },
  { value: '0', label: 'No' },
]

/** BPLO item B6's six, worded as the wizard words them. */
const ECONOMIC_ORGANIZATIONS: { value: string; label: string }[] = [
  { value: 'single_establishment', label: 'Single Establishment' },
  { value: 'branch', label: 'Branch' },
  { value: 'establishment_and_main_office', label: 'Establishment and Main Office' },
  { value: 'main_office_only', label: 'Main Office only' },
  { value: 'ancillary_unit', label: 'Ancillary Unit' },
  { value: 'others', label: 'Others' },
]

/**
 * Every answer an officer may correct, and the rule it is held to.
 *
 * A registry rather than a prop on each box, because the Save button has
 * to know whether the WHOLE buffer is valid while the boxes are scattered
 * through two thousand lines of sheet. One place to read, and one place a
 * reviewer can check against the API's rules.
 *
 * `rule` names the wizard's own check. That is the client's instruction of
 * 30 September 2026 — that these carry the validation of their original
 * counterparts — meant the only way it cannot drift: by calling the
 * function the form calls, not by copying what it does today.
 *
 * The rest carry `optional` and a length, which is what `validateBusiness`
 * asks of them. A key ABSENT from here is not editable at all.
 */
const EDIT_FIELDS: Record<
  string,
  { rule?: string; optional?: boolean; maxLength?: number; max?: number }
> = {
  /* Section A — business and registration. */
  registration_type: {},
  registration_number: { rule: 'form:registration_number' },
  tin: { rule: 'form:tin' },
  name: { rule: 'form:name' },
  trade_name: { rule: 'form:trade_name' },
  'address.telephone': { rule: 'form:telephone' },
  'address.mobile_number': { rule: 'form:mobile_number' },
  'address.email': { rule: 'form:email' },
  'address.website': { rule: 'form:website' },
  /*
   * Items 10 to 14. Optional at the API and optional here: the paper
   * marks none of them required, and a blank is the applicant having
   * cleared a prefill rather than an answer missing.
   */
  'owner.surname': { optional: true, maxLength: 100 },
  'owner.given_name': { optional: true, maxLength: 100 },
  'owner.middle_name': { optional: true, maxLength: 100 },
  'owner.suffix': { optional: true, maxLength: 20 },
  'owner.gender': { optional: true },
  president_officer_name: { rule: 'form:president_officer_name' },
  citizenship: { rule: 'form:citizenship' },
  capital_participation_filipino: { rule: 'form:capital_participation' },

  /* Section B — operation. */
  economic_organization: { optional: true },
  economic_organization_others: { optional: true, maxLength: 255 },
  capital_investment: { rule: 'form:capital_investment' },
  has_tax_incentives: {},
  is_rented: {},

  /* The premises. */
  'address.house_bldg_no': { optional: true, maxLength: 120 },
  'address.street': { maxLength: 255 },
  'address.block': { optional: true, maxLength: 40 },
  'address.lot': { optional: true, maxLength: 40 },
  'address.lot_area_sqm': { optional: true, max: 10000000 },
  'address.line2': { optional: true, maxLength: 255 },
  'address.barangay_id': {},
  emergency_contact_name: { optional: true, maxLength: 255 },
  emergency_contact_number: { optional: true, maxLength: 40 },
}

/**
 * What is wrong with this answer, in the words the applicant would see.
 *
 * Runs the wizard's rule where the field has one. The fallback is not a
 * pass: a field with no named rule is still held to required-ness and to
 * the column's length, which is what the API would refuse it for anyway —
 * better said at the box than as a 422 after the confirmation dialog.
 */
function editFieldError(key: string, value: string): string | undefined {
  const spec = EDIT_FIELDS[key]
  if (spec === undefined) return undefined
  if (spec.rule !== undefined) return scalarFieldRule(spec.rule).validate(value)

  const trimmed = value.trim()
  if (spec.optional !== true && trimmed === '') return 'This field is required.'
  if (spec.maxLength !== undefined && trimmed.length > spec.maxLength) {
    return `Keep this to ${spec.maxLength} characters or fewer.`
  }
  if (spec.max !== undefined && trimmed !== '') {
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > spec.max) {
      return 'Enter a number, and no more than the field allows.'
    }
  }

  return undefined
}

/**
 * What the form calls this field, for the confirmation dialog.
 *
 * Numbered as the paper numbers it. An officer about to overwrite a
 * citizen's declaration should read the list in the words the citizen was
 * asked in — `address.house_bldg_no` is a path, not a question.
 */
const EDIT_FIELD_LABELS: Record<string, string> = {
  registration_type: '1. Form of Organization',
  registration_number: '2. Registration Number',
  tin: '3. Tax Identification Number (TIN)',
  name: '4. Business Name',
  trade_name: '5. Trade Name / Franchise',
  'address.telephone': '6. Telephone (Landline)',
  'address.mobile_number': '7. Mobile Number',
  'address.email': '8. E-mail Address',
  'address.website': '9. Website Address',
  'owner.surname': '10. Surname',
  'owner.given_name': '11. Given Name',
  'owner.middle_name': '12. Middle Name',
  'owner.suffix': '13. Suffix',
  'owner.gender': '14. Gender',
  president_officer_name: '15. Name of President / Officer in Charge',
  citizenship: '16. Citizenship (of President/OIC)',
  capital_participation_filipino: '17. Capital Participation (% Filipino)',
  economic_organization: 'B5. Economic Organization',
  economic_organization_others: 'B5. Economic Organization — others',
  capital_investment: 'B6. Capital Investment',
  has_tax_incentives: 'B7. Tax Incentives from a Government Entity',
  is_rented: 'B8. Do you pay rent for occupying a place of business?',
  'address.house_bldg_no': 'House / Bldg No.',
  'address.street': 'Street',
  'address.block': 'Block',
  'address.lot': 'Lot',
  'address.lot_area_sqm': 'Lot Area (sq. m.)',
  'address.line2': 'Locational Group / Landmark',
  'address.barangay_id': 'Barangay',
  emergency_contact_name: 'Emergency Contact Person',
  emergency_contact_number: 'Emergency Contact Number',
}

/** The label, or the path itself rather than a blank if one is missed. */
function editFieldLabel(key: string): string {
  return EDIT_FIELD_LABELS[key] ?? key
}

/**
 * A buffered value as the officer should read it back.
 *
 * The buffer holds what the COLUMN holds — `sole_proprietorship`, `M`,
 * `1` — because that is what gets posted. A confirmation dialog that
 * printed those would be asking the officer to approve a change written
 * in the database's words rather than the form's.
 *
 * The barangay is the exception: its value is an id, and the name lives
 * in a list the page fetches, so the caller passes the lookup in.
 */
function editFieldDisplay(
  key: string,
  value: string,
  barangays: { id: number; name: string }[],
): string {
  if (value.trim() === '') return '(blank)'

  const from = (options: { value: string; label: string }[]) =>
    options.find((o) => o.value === value)?.label ?? value

  if (key === 'registration_type') return from(ORGANIZATION_FORMS)
  if (key === 'owner.gender') return from(GENDERS)
  if (key === 'economic_organization') return from(ECONOMIC_ORGANIZATIONS)
  if (key === 'has_tax_incentives' || key === 'is_rented') return from(YES_NO)
  if (key === 'address.barangay_id') {
    return barangays.find((b) => String(b.id) === value)?.name ?? value
  }

  return value
}

/**
 * One editable answer, in the shape the applicant answered it.
 *
 * The client, 30 September 2026: *"if radio buttons were used in the original,
 * the admin view should also see radio buttons."* A record sheet that turns
 * every question into a text box asks a different question from the form —
 * "Sole Proprietorship" typed into a free field is not the choice of four the
 * applicant was given, and it can be spelled wrong.
 *
 * The error comes from `scalarFieldRule`, which is the wizard's own rule for
 * this code, so a TIN is checked here exactly as it was checked when it was
 * first asked for. Shown under the control, as the form shows it.
 */
function FieldEditor({
  fieldKey,
  label,
  control,
  value,
  error,
  onChange,
}: {
  fieldKey: string
  label: string
  control: FieldControl
  value: string
  error?: string
  onChange: (value: string) => void
}) {
  const invalid = error !== undefined && error !== ''
  /*
   * The keyboard and the length the wizard gives this field, taken from
   * the same rule object the validation comes from. A TIN box that brings
   * up a letter keypad on a tablet is a different field from the one the
   * applicant filled in, whatever it validates to.
   */
  const rule = EDIT_FIELDS[fieldKey]?.rule
  const hints = rule === undefined ? undefined : scalarFieldRule(rule)

  if (control.kind === 'radio') {
    return (
      <>
        {/*
          The form's own chips, not a dropdown. A choice of four the applicant
          could see at once should not become a menu the officer has to open.
        */}
        <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
          {control.options.map((o) => {
            const selected = o.value === value

            return (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onChange(o.value)}
                className={`inline-flex items-center gap-2 rounded-full border-2 px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                  selected
                    ? 'border-royal bg-input text-ink'
                    : 'border-input-border bg-input/60 text-ink-secondary hover:bg-input'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-3 w-3 rounded-full border-2 ${
                    selected ? 'border-royal bg-royal' : 'border-input-border bg-white'
                  }`}
                />
                {o.label}
              </button>
            )
          })}
        </div>
        {invalid && <FieldEditorError id={fieldKey}>{error}</FieldEditorError>}
      </>
    )
  }

  if (control.kind === 'select') {
    return (
      <>
        <select
          value={value}
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `edit-error-${fieldKey}` : undefined}
          onChange={(e) => onChange(e.target.value)}
          className={`w-full rounded-lg border bg-input px-3.5 py-2 text-sm text-ink focus:outline-none ${
            invalid ? 'border-s-red' : 'border-input-border focus:border-royal'
          }`}
        >
          {/*
            A named empty row, and not for tidiness. The barangay list is
            fetched when Edit is switched on, so for a moment the select has
            no option matching the filing's own barangay — without a row to
            land on, the browser shows the FIRST barangay in the city as
            though it were the answer on the form.
          */}
          <option value="">— not selected —</option>
          {control.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {invalid && <FieldEditorError id={fieldKey}>{error}</FieldEditorError>}
      </>
    )
  }

  return (
    <>
      <input
        value={value}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `edit-error-${fieldKey}` : undefined}
        inputMode={hints?.inputMode}
        maxLength={hints?.maxLength ?? EDIT_FIELDS[fieldKey]?.maxLength}
        placeholder={hints?.placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full rounded-lg border bg-input px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none ${
          invalid ? 'border-s-red' : 'border-input-border focus:border-royal'
        }`}
      />
      {invalid && <FieldEditorError id={fieldKey}>{error}</FieldEditorError>}
    </>
  )
}

/** The rule's own words, under the control that broke it. */
function FieldEditorError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={`edit-error-${id}`} role="alert" className="mt-1 text-xs font-medium text-s-red">
      {children}
    </p>
  )
}
/** A read answer on the sheet: see Field. */
const ANSWER_CLS = 'mt-auto break-words rounded-md bg-royal-tint px-2.5 py-1 text-sm font-semibold text-ink'

function Field({
  label,
  value,
  /*
   * The return-target code(s) this box shows, for fields an officer can send
   * back. Several where one box holds several answers, so a correction to any
   * of them is reported against the box the reader is looking at.
   */
  targets,
  /*
   * Grid placement only — `sm:col-span-2`, `sm:col-start-1` and the like. The
   * flex `grow basis-[…]` widths this used to take went with the flex rows
   * (19 October 2026); every answer is one cell of `SHEET_GRID` now.
   */
  className = '',
  /*
   * What this box becomes in Edit mode when the seat may change it — see
   * `FieldEdits.mayEdit`. Kept on locked answers too: the rules come from the
   * API, so an answer the server unlocks tomorrow needs no change here.
   */
  edit,
  /** Overrides the context's lock sentence (a system-derived answer, say). */
  lockTip,
  /*
   * Which return remarks print under this answer. Defaults to its `targets`
   * on the main form; an office sheet's answer passes its key and permit.
   * `[]` where several boxes share one target (the address parts), so the
   * same remark is printed once, under Street, not six times.
   */
  notes,
}: {
  label: string
  value: string
  targets?: string[]
  className?: string
  edit?: FieldEdit
  lockTip?: string
  notes?: { code: string; permitTypeCode?: string | null }[]
}) {
  const corrections = useContext(FieldCorrections)
  const rounds = useContext(ReturnRounds)
  const noteList = notes ?? (targets ?? []).map((code) => ({ code, permitTypeCode: null }))
  const edits = useContext(FieldEdits)
  const editable = edits !== null && edit !== undefined && edits.mayEdit(edit.key)
  /*
   * In Edit mode every answer this seat may NOT change says so, with the
   * client's sentence (19 October 2026) on hover and to a screen reader —
   * a value that silently refuses to become a box reads as a broken page.
   */
  const locked = edits !== null && !editable
  const tip = lockTip ?? edits?.lockTip ?? LOCKED_TOOLTIP
  const control = edit?.control ?? { kind: 'text' as const }
  /* Chips need the row: four or six of them do not fit in a quarter. */
  const wide = editable && control.kind === 'radio' && control.options.length > 2

  const history = (targets ?? [])
    .flatMap((t) => corrections.get(t) ?? [])
    .sort((a, b) => Date.parse(b.at ?? '') - Date.parse(a.at ?? ''))

  return (
    <dl className={`flex min-w-0 flex-col ${className} ${wide ? '!col-span-full' : ''}`}>
      {/*
        The label small and muted, the value in ink at medium weight: the
        weight is what makes the answer read as the answer now that the box
        is gone. The CORRECTED badge stays inline after the label (rose, the
        palette's Returned hue — a correction is what answers a return).
      */}
      {/*
        A column with the answer at its foot, so every box on a row sits on
        one line even when a label beside it wraps to two (20 October 2026:
        the TIN label pushed its answer down and the row went uneven).
      */}
      <dt className="mb-1 text-xs leading-snug text-ink-muted">
        {label}
        {locked && (
          <span title={tip} className="ml-1 inline-flex align-[-1px] text-ink-muted">
            <LockIcon size={11} aria-hidden="true" />
            <span className="sr-only"> — locked. {tip}</span>
          </span>
        )}
        {history.length > 0 && (
          <span
            title="The applicant changed this after your office returned the filing."
            className="ml-1.5 inline-block whitespace-nowrap rounded-full bg-s-rose px-1.5 py-px align-middle text-[9px] font-bold uppercase tracking-wide text-white"
          >
            Corrected
          </span>
        )}
      </dt>
      {editable && edits !== null && edit !== undefined ? (
        <dd className="mt-auto">
          <FieldEditor
            fieldKey={edit.key}
            label={label}
            control={control}
            /*
             * The buffer first, then the RAW answer where the box was
             * given one, and only then the printed value. An input shown
             * "Sole Proprietorship" would post the label back.
             */
            value={edits.values[edit.key] ?? edit.value ?? value}
            error={edits.errors[edit.key]}
            onChange={(v) => edits.set(edit.key, v)}
          />
        </dd>
      ) : (
        /*
          The answer in a soft box of its own, so it cannot be read as another
          label (20 October 2026). Client: "The field title and field answers
          are hard to distinguish. Put something to make the answer stand
          out." Weight alone was the previous answer, and it was not enough.
        */
        <dd className={ANSWER_CLS}>{value || '—'}</dd>
      )}
      {history.length > 0 && <FieldHistory history={history} label={label} />}
      {noteList.map((n) => (
        <ReturnedFieldNote
          key={`${n.permitTypeCode ?? ''}:${n.code}`}
          rounds={rounds}
          code={n.code}
          permitTypeCode={n.permitTypeCode ?? null}
          className="mt-0.5"
        />
      ))}
    </dl>
  )
}
/**
 * The zoning sheet's CHECKLIST OF REQUIREMENTS, as the deciding office reads it.
 *
 * The applicant sees this list on their own sheet and CPDD is the office that
 * acts on it — a locational clearance is decided against a title deed, a tax
 * declaration and a sketch of the site, none of which the form answers carry. A
 * checklist visible to only one of the two seats would be half a feature, and
 * the same "two doors, two answers" shape this file has been repaired for
 * repeatedly, so `ApplicationResource` builds it from the same
 * `App\Support\ZoningRequirements` the applicant's screen reads.
 *
 * It names the files rather than offering them: every one of them is an
 * ordinary `ApplicationDocument` and is already listed, with its own view and
 * download controls, under Uploaded Requirements below. A second download path
 * to the same file is a second thing to keep working.
 *
 * Read-only, and not because of a permission — which rows apply is derived from
 * the filing, and what satisfies each is a file the applicant attached. The
 * office acts on this by approving or returning the clearance.
 */
function RequirementsRead({
  code,
  rows,
  corrections = [],
}: {
  code?: string
  rows: OfficeFormRequirement[]
  /** What the applicant changed on the rows this office last returned. */
  corrections?: ClearanceCorrection[]
}) {
  const outstanding = rows.filter((r) => !r.satisfied).length
  const rounds = useContext(ReturnRounds)

  /*
   * The newest change per row. The payload is newest-first, so the first
   * one seen for a code is the one that answers this office's last return;
   * anything older belongs to a round already settled.
   */
  const changed = new Map<string, ClearanceCorrection>()
  for (const c of corrections) {
    if (!changed.has(c.target)) changed.set(c.target, c)
  }

  return (
    <div className="mt-3 rounded-lg border border-line bg-white px-4 py-2.5">
      {/*
        The two papers that ask for documents call the box different things —
        CPDD's "CHECKLIST OF REQUIREMENTS" and CENRO's "REQUIREMENTS FOR
        APPLICATION" — and an officer reading their own form against the screen
        should see their own heading.
      */}
      <p className="text-[11px] font-bold uppercase tracking-wide text-ink-secondary">
        {code === 'CEC' ? 'Requirements for Application' : 'Checklist of Requirements'}
      </p>
      <p className="mt-1 text-xs text-ink-muted">
        {outstanding === 0
          ? 'Everything on this list is on the filing.'
          : `${outstanding} of ${rows.length} not on the filing. The files are under Uploaded Requirements below.`}
      </p>
      {/*
        BPLO's Section C row, the component itself — not a copy of it.

        The client, 30 September 2026, comparing the two screens: *"Layout
        seems to be very different again with the BPLO admin. FIX THIS."*
        The previous attempt rewrote the markup by eye and drifted on the
        first edit. There is one row component now, so there is nothing left
        to drift.
      */}
      <ul className={`mt-1.5 ${DOCUMENT_LIST}`}>
        {rows.map((row) => {
          /*
            Every file on the row. `documents` is the list the API sends;
            `document` is its first, and the fallback keeps the sheet
            rendering against a payload from before 30 September 2026.
          */
          const files = row.documents ?? (row.document === null ? [] : [row.document])

          /*
            Whether this row moved since the office returned it.

            UNCHANGED is shown rather than hidden, and it is the case worth
            showing: the resubmit gate lets a file the office called wrong
            come back identical — refusing would trap an applicant whose
            document was right, since a returned clearance can only go back
            to For Approval and no office can wave one through — so this is
            how the office learns it, instead of opening the file again to
            find out.
          */
          const moved = row.code === null ? undefined : changed.get(row.code)
          const was = (moved?.old_value ?? '').trim()
          const now = (moved?.new_value ?? '').trim()
          const footer =
            moved === undefined ? undefined : was === now ? (
              <p className="text-xs font-semibold text-s-orange">
                Unchanged since you returned it
              </p>
            ) : (
              <p className="text-xs text-ink-secondary">
                <span className="font-semibold text-s-green">Changed</span> — was{' '}
                <span className="line-through">{was === '' ? 'nothing attached' : was}</span>
              </p>
            )

          /*
            Nothing attached. <DocumentRow> needs a document, and a checklist
            row without one still has to appear — that is what a checklist is
            for — so it gets the same shell with the meta line saying what is
            missing instead of a filename.
          */
          if (files.length === 0) {
            return (
              <li key={row.key} className="py-1.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <FileGlyph className="shrink-0 text-ink-muted" />
                  {/* The requirement's name in full, as on a row with a file. */}
                  <p className="min-w-0 flex-1 text-sm">
                    <span className="break-words font-semibold leading-snug text-ink">{row.label}</span>{' '}
                    <span className="text-xs text-ink-muted">
                      {row.reference
                        ? row.reference
                        : row.source === 'sheet'
                          ? 'This sheet — complete once submitted.'
                          : 'Not on file.'}
                    </span>
                  </p>
                </div>
                {row.code !== null && (
                  <ReturnedFieldNote
                    rounds={rounds}
                    code={row.code}
                    permitTypeCode={code ?? null}
                    className="pl-7"
                  />
                )}
                {footer !== undefined && <div className="mt-0.5 pl-7">{footer}</div>}
              </li>
            )
          }

          /*
            Adapted into the shape <DocumentRow> reads. A checklist file
            carries `filename` and `uploaded_at` where an application document
            carries `original_filename` and `created_at`; the requirement's
            own label stands in for the document type's name, which is what
            the row is called on this sheet.

            Newest first, as the API sends them, so the head of the list is
            the current copy and the rest fold away behind it — the same
            treatment Section C gives a requirement answered more than once.
          */
          const [current, ...earlier] = files
          const asDocument = (file: (typeof files)[number]): AppDocument => ({
            id: file.id,
            document_type: { id: 0, code: row.code ?? row.key, name: row.label },
            original_filename: file.filename,
            size_bytes: file.size_bytes ?? 0,
            created_at: file.uploaded_at ?? '',
            download_url: '',
          })

          return (
            <DocumentRow
              key={row.key}
              group={{
                code: row.code ?? row.key,
                current: asDocument(current),
                earlier: earlier.map(asDocument),
                /*
                  Section C badges a copy that arrived after the filing was
                  returned. The office sheet says the same thing in its own
                  footer, with the before-and-after the correction records —
                  so badging it here as well would say it twice.
                */
                resubmitted: false,
              }}
              footer={footer}
              notePermitTypeCode={code ?? null}
            />
          )
        })}
      </ul>
    </div>
  )
}

/** A FOR OFFICE USE ONLY value the officer is not filling in right now — as text, like the sheet. */
function OfficeReadout({ label, value }: { label: string; value: string }) {
  return (
    <dl className="flex min-w-0 flex-col">
      <dt className="mb-1 text-xs leading-snug text-ink-muted">{label}</dt>
      {/* White on the office-use card's amber, rather than the sheet's blue. */}
      <dd className="mt-auto break-words rounded-md bg-white/80 px-2.5 py-1 text-sm font-semibold text-ink">
        {value || '—'}
      </dd>
    </dl>
  )
}

/*
 * Uploaded requirement. The two actions moved to <DocumentActions> (item 96):
 * they were written here for item 55 and stayed here, so the applicant's own
 * screens never got them and the bug read as unfixed from the other seat. The
 * shared control also carries the accessible names — a column of buttons all
 * called "View" does not say which of nine documents it opens.
 */
/** One requirement: the copy that counts, and whatever came before it. */
type RequirementGroup = {
  code: string
  current: AppDocument
  /** Newest first. Kept on the filing, folded away in the sheet. */
  earlier: AppDocument[]
  /** Did the current copy arrive after this filing was last handed back? */
  resubmitted: boolean
}

/**
 * One row of Section C — a requirement, not a file.
 *
 * ── Why one row and not one per upload ──────────────────────────────────────
 *
 * `documents.upload` APPENDS, so a requirement the applicant answered twice
 * has two files against it. Listing both put three rows reading "Proof of
 * Business Registration" on the client's sheet, and Section C is a checklist:
 * an officer should be able to count it. The current copy is the row; the rest
 * are history and sit behind a fold.
 *
 * Keeping them is deliberate — see the note at the head of this patch. The
 * refused copy is the evidence of what was refused, and a remark that points
 * at a deleted file cannot be checked by anybody.
 */
/*
 * Section C as a compact list (client, 19 October 2026: documents as "a
 * compact list (name, status, view/download, return action) instead of large
 * cards"). Two columns on a wide screen, one row per requirement, divided by
 * hairlines rather than boxed.
 */
const DOCUMENT_LIST = 'grid grid-cols-1 divide-y divide-line lg:grid-cols-2 lg:gap-x-8 lg:divide-y-0 [&>li]:border-line lg:[&>li]:border-b'

function DocumentRow({
  group,
  footer,
  onReturn,
  notePermitTypeCode = null,
}: {
  group: RequirementGroup
  /*
   * An extra line under the row. The office sheet puts "Changed — was…"
   * here on a requirement it asked about; BPLO passes nothing.
   */
  footer?: ReactNode
  /**
   * Open the Return composer with this requirement already ticked. Passed
   * only where Return is on offer (Edit mode, a seat that may return it).
   */
  onReturn?: () => void
  /** Whose sheet the return remarks come from: null = the main form. */
  notePermitTypeCode?: string | null
}) {
  const { current, earlier, resubmitted } = group
  const rounds = useContext(ReturnRounds)
  const [showEarlier, setShowEarlier] = useState(false)

  /*
   * A button with aria-expanded/aria-controls, never <details>: a passing
   * test asserts this page has no <details>.
   */
  const earlierId = `requirement-history-${current.id}`

  return (
    <li className="py-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <FileGlyph className="shrink-0 text-royal" />
        {/*
          The requirement's name in full, wrapping if it must; the file name
          under it on one line, cut short, whole on hover (3 November 2026:
          "The full title/name of the document … should be seen").
        */}
        <div className="min-w-0 flex-1">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 break-words text-sm font-semibold leading-snug text-ink">
            {current.document_type.name}
          </span>
          {/*
            The status, in words: Re-uploaded when this copy answers a return,
            otherwise the file itself. The one thing the officer came back to
            look at is the one thing badged.
          */}
          {resubmitted && (
            <span
              title="Sent after this filing was returned — this is the copy answering it."
              className="shrink-0 rounded-full bg-s-rose px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-white"
            >
              Re-uploaded
            </span>
          )}
        </p>
        <p className="truncate text-xs text-ink-muted" title={current.original_filename}>
          {current.original_filename} · {formatBytes(current.size_bytes)}
          {(earlier.length > 0 || resubmitted) && <> · {formatVersionDate(current.created_at)}</>}
        </p>
        </div>
        {earlier.length > 0 && (
          <button
            type="button"
            onClick={() => setShowEarlier((open) => !open)}
            aria-expanded={showEarlier}
            aria-controls={earlierId}
            aria-label={`${showEarlier ? 'Hide' : 'Show'} the ${earlier.length} earlier ${
              earlier.length === 1 ? 'copy' : 'copies'
            } of ${current.document_type.name}`}
            className="rounded text-xs font-semibold text-royal hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-royal"
          >
            {earlier.length} earlier
          </button>
        )}
        {onReturn && (
          <button
            type="button"
            onClick={onReturn}
            aria-label={`Return the filing about ${current.document_type.name}`}
            className="rounded px-1 text-xs font-semibold text-s-orange-ink underline underline-offset-2 hover:bg-s-orange-tint"
          >
            Return
          </button>
        )}
        <DocumentActions
          id={current.id}
          filename={current.original_filename}
          label={current.document_type.name}
        />
      </div>

      {earlier.length > 0 && (
        /*
          `hidden` rather than unmounted: `aria-controls` must point at an
          element that exists, and `hidden` keeps a closed fold out of the
          accessibility tree and out of find-in-page.
        */
        <ul id={earlierId} hidden={!showEarlier} className="mt-1.5 space-y-1 pl-7">
          {earlier.map((doc) => (
            <li
              key={doc.id}
              className="flex items-center justify-between gap-3 rounded-md bg-canvas px-2.5 py-1"
            >
              <p className="min-w-0 truncate text-xs text-ink-secondary" title={doc.original_filename}>
                {doc.original_filename} · {formatBytes(doc.size_bytes)} ·{' '}
                {formatVersionDate(doc.created_at)}
              </p>
              <DocumentActions
                id={doc.id}
                filename={doc.original_filename}
                label={`${doc.document_type.name} (earlier copy)`}
              />
            </li>
          ))}
        </ul>
      )}

      <ReturnedFieldNote
        rounds={rounds}
        code={group.code}
        permitTypeCode={notePermitTypeCode}
        className="pl-7"
      />
      {footer !== undefined && <div className="mt-0.5 pl-7">{footer}</div>}
    </li>
  )
}
/** Floating white remark bubble (p56/p71). */
function RemarkBubble({
  author,
  remark,
  items = [],
}: {
  author: string
  remark: string
  /**
   * The named rows and what was said about each, when the return had
   * them. Empty for a return written as plain prose, which falls back to
   * `remark` — the composed sentence built for the places that carry one.
   */
  items?: { label: string; note: string }[]
}) {
  return (
    <div className="rounded-xl bg-white p-4 shadow-card">
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-royal text-white">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-4 0-7 2-7 4.5V20h14v-1.5C19 16 16 14 12 14Z" />
          </svg>
        </span>
        <p className="text-sm font-bold text-ink">{author}</p>
      </div>
      {/*
        One box per field, because three returned rows are three things to
        deal with. Run together as "A: …; B: …; C: …" they read as one
        paragraph and the officer has to parse the semicolons to count
        what they asked for.
      */}
      {items.length > 0 ? (
        <ul className="mt-2.5 space-y-2">
          {items.map((it) => (
            <li
              key={it.label}
              className="rounded-lg border-l-4 border-s-rose bg-input px-3.5 py-2"
            >
              <p className="text-sm font-semibold text-ink">{it.label}</p>
              <p className="mt-0.5 text-sm italic text-ink-secondary">“{it.note}”</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2.5 rounded-lg bg-input px-3.5 py-2 text-sm text-ink">{remark}</p>
      )}
    </div>
  )
}

/** What each decision does, said where it is being made rather than after. */
const REMARK_COPY = {
  reject: {
    heading: 'Reject this application',
    label: 'Reason for rejection',
    help: 'This ends the application for every office. The applicant sees this reason on their Track page, so say what was wrong.',
    confirm: 'Reject application',
    confirmCls: 'bg-s-red hover:brightness-110',
  },
  /*
   * The office's own refusal — between the other two in severity, and the
   * help text is where that is said. It names the consequence the officer is
   * about to cause to a certificate the applicant is already holding, which
   * is not something to discover from the notification they receive.
   */
  reject_permit: {
    heading: 'Reject this permit',
    label: 'Why this permit cannot be granted',
    help: 'Final for this permit — use Return instead if the applicant can fix it. This suspends their '
      +'Business Permit until they apply again and your office approves it. They see this reason.',
    confirm: 'Reject permit',
    confirmCls: 'bg-s-red hover:brightness-110',
  },
  return: {
    heading: 'Return to the applicant',
    label: 'What the applicant must fix',
    /*
     * This help only ever renders under the WHOLE-FILING box — the
     * per-field boxes carry their own placeholder — so it describes that
     * case rather than returns in general, which is what made it read as
     * advice about the fields listed above it.
     */
    help: 'No field is ticked, so the applicant reopens the whole form and sees this on their Track page.',
    confirm: 'Return application',
    confirmCls: 'bg-royal hover:bg-royal-hover',
  },
  /*
   * Changing an instruction already given, which is not a return: the
   * filing is with the applicant and stays there, nothing transitions,
   * and the history does not record a second round. Reusing Return's
   * words put "Return application" on a button that returns nothing.
   */
  amend: {
    heading: 'Change what you asked for',
    label: 'What the applicant must fix',
    help: 'No field is ticked, so the applicant reopens the whole form and sees this on their Track page.',
    confirm: 'Save changes',
    confirmCls: 'bg-royal hover:bg-royal-hover',
  },
} as const

/**
 * Floating remark composer popup (p70) — used for Reject and Return.
 *
 * The remark is required for both, and not only because the button is disabled
 * without one: a rejection with no reason gives the applicant a dead filing and
 * nothing to do about it, which is the half of checklist item 80 that is not
 * about buttons. The API agrees — `reason` on POST /applications/{id}/reject
 * and `remarks` on POST /assignments/{id}/return are both `required`.
 *
 * The popup used to say only the officer's name, so Reject and Return opened
 * the identical box and the only thing distinguishing the strongest action in
 * the system from a recoverable one was which control you had clicked a moment
 * earlier.
 */
function RemarkPopup({
  action,
  officer,
  initialText,
  targets,
  initialPicked = [],
  initialNotes = {},
  submitting,
  error,
  onCancel,
  onConfirm,
  chrome = 'panel',
}: {
  action: 'reject' | 'reject_permit' | 'return' | 'amend'
  officer: string
  /**
   * Evaluator Remarks, carried in rather than discarded (SEP-6).
   *
   * Seeded into the textarea as a starting point the officer can edit, never
   * sent on its own: the confirm button still reads what is in the box at the
   * moment it is pressed, and an empty box still refuses. Safe as a `useState`
   * initialiser because this component is mounted fresh each time `popup` is
   * set and unmounted when it clears, so there is no second render in which
   * the prop could go stale against typed text.
   */
  initialText: string
  /**
   * The things this return could be ABOUT — the sheet's own checklist rows and
   * its answers, as { value, label } pairs.
   *
   * ── Why a list and not a parse of the prose ──────────────────────────────
   *
   * The client's worry, 17 September 2026: *"how can a free text match what is
   * specifically asked. There could be database matching issues for this."*
   * Right — so nothing matches the text. The officer writes whatever they want
   * AND optionally ticks the subject here, and the tick is a code the system
   * already owns. Highlighting the row on the applicant's sheet is then a key
   * lookup rather than a search, immune to synonyms, Filipino and typos.
   *
   * Empty on the reject composer and on sheets with nothing to point at, in
   * which case the control is not rendered at all.
   */
  targets: { value: string; label: string; group?: string }[]
  /**
   * The codes to open with ticked, and what was said about each.
   *
   * Empty for a fresh Return. Filled when AMENDING, because the officer is
   * editing an instruction rather than writing one: the pointer is
   * replaced wholesale on every write, so an officer who opened a blank
   * list to add one field would silently drop the other two.
   */
  initialPicked?: string[]
  initialNotes?: Record<string, string>
  submitting: boolean
  error: string | null
  onCancel: () => void
  /*
   * `remedy` is only ever non-empty for a permit refusal. It is a third
   * argument rather than a second popup because it is the same act: the
   * officer is writing one decision, in two halves, and splitting the
   * screen would let them send the verdict without the route out of it.
   */
  onConfirm: (
    text: string,
    target: string | null,
    remedy: string,
    /** One remark per ticked field, keyed by its `form:` code. */
    notes: Record<string, string>,
  ) => void
  /**
   * Where this is drawn.
   *
   * `panel` is the floating composer in the aside — the original, still used
   * by Reject and Reject this permit. `modal` puts the same body inside
   * `ProtoModal`, which traps focus and closes on Escape, and lets that
   * component own the heading and the two buttons instead of drawing a
   * second set inside its own frame.
   */
  chrome?: 'panel' | 'modal'
}) {
  const [text, setText] = useState(initialText)
  /*
   * The ticked codes, in the order the list offers them rather than the
   * order they were clicked — so the stored pointer reads down the form the
   * way the applicant will meet it, and two officers ticking the same three
   * fields store the same string.
   */
  /*
   * Seeded once, from the return being amended. `useState`'s initialiser
   * rather than an effect: the composer is mounted fresh each time it
   * opens, so there is nothing to re-sync and an effect would only add a
   * way for the officer's own edits to be overwritten under them.
   *
   * Filtered against `targets`, so a pointer naming a field this sheet no
   * longer offers — a requirement retired since the return — does not tick
   * a box that is not there and cannot be unticked.
   */
  const [picked, setPicked] = useState<string[]>(() =>
    targets.map((t) => t.value).filter((v) => initialPicked.includes(v)),
  )
  const togglePicked = (value: string) =>
    setPicked((prev) =>
      prev.includes(value)
        ? prev.filter((v) => v !== value)
        : targets.map((t) => t.value).filter((v) => v === value || prev.includes(v)),
    )
  /*
   * What is wrong with each ticked field, keyed by its code. Kept for a
   * field that is later UNTICKED rather than deleted, so an officer who
   * unticks by accident and ticks again gets their sentence back; only the
   * currently picked codes are ever read or sent.
   */
  const [notes, setNotes] = useState<Record<string, string>>(initialNotes)
  const [remedy, setRemedy] = useState('')
  /*
   * A refusal costs the applicant their business permit, so it may not be
   * sent without saying what would settle it. Every other decision on this
   * screen leaves this empty and is unaffected.
   */
  const needsRemedy = action === 'reject_permit'
  const copy = REMARK_COPY[action]
  /*
   * A return that names fields is made of its per-field notes, so EVERY
   * ticked field needs one — a field ticked and left blank tells the
   * applicant to fix something without saying what is wrong with it, which
   * is the state this whole feature exists to remove.
   */
  const perField = picked.length > 0
  const missingNote = perField && picked.some((code) => (notes[code] ?? '').trim() === '')
  const empty = perField ? missingNote : !text.trim()
  const blocked = empty || (needsRemedy && remedy.trim() === '')
  /*
   * Comma-joined into the one `remarks_target` column. `ReturnTargets` on
   * the API reads it back the same way, and a single code — every return
   * written before today — is a valid list of one.
   */
  const send = () => {
    /*
     * The composed sentence, for the places that carry ONE remark: the
     * assignment row, the status-history note and the applicant's
     * notification. The per-field notes travel separately and are what the
     * applicant actually reads beside each box.
     */
    const composed = picked
      .map((code) => {
        const label = targets.find((t) => t.value === code)?.label ?? code

        return `${label}: ${(notes[code] ?? '').trim()}`
      })
      .join('; ')

    onConfirm(
      perField ? composed : text.trim(),
      perField ? picked.join(',') : null,
      remedy.trim(),
      perField ? Object.fromEntries(picked.map((c) => [c, (notes[c] ?? '').trim()])) : {},
    )
  }
  /*
   * The heading and the officer's name, drawn only in the panel. In a modal
   * `ProtoModal` prints the heading in its own bar, and repeating it here
   * would give the dialog two titles.
   */
  const body = (
    <>
      {chrome === 'panel' && (
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-royal text-white">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-4 0-7 2-7 4.5V20h14v-1.5C19 16 16 14 12 14Z" />
          </svg>
        </span>
        <div className="min-w-0">
          <p className="text-sm font-bold text-ink">{copy.heading}</p>
          <p className="truncate text-xs text-ink-muted">{officer}</p>
        </div>
      </div>
      )}
      {/*
        Above the box, because it is the smaller decision and answering it first
        makes the prose easier to write — "what is this about" then "what is
        wrong with it". Optional, and labelled so: a required picker would turn
        free text into a form, which is the opposite of what was asked for.
      */}
      {targets.length > 0 && (
        <fieldset className="mt-3 block">
          <legend className="text-xs font-bold text-ink">
            Which fields must they correct?{' '}
            {/*
              "(optional)" alone did not say what skipping it DOES, so an
              officer met two boxes and had to work out which one the
              filing would travel on. The alternative is named instead.
            */}
            <span className="font-normal text-ink-muted">
              — or leave empty to send the whole form back
            </span>
          </legend>
          {/*
            A scrolling box of checkboxes rather than `<select multiple>`, which
            drops the whole selection on a stray plain click — see the note at
            the top of this patch. Capped in height because thirty options would
            otherwise push the remark box and the buttons off the screen.
          */}
          <div className="mt-1.5 max-h-56 overflow-y-auto rounded-lg border border-input-border bg-input px-3 py-2">
            {Object.entries(
              targets.reduce<Record<string, typeof targets>>((acc, t) => {
                const key = t.group ?? ''
                ;(acc[key] ??= []).push(t)

                return acc
              }, {}),
            ).map(([group, rows]) => (
              <div key={group} className="mb-2 last:mb-0">
                {/*
                  The wizard's own section names. An officer looking for "the
                  barangay" should not read past seventeen registration
                  questions to find out whether it is in the list.
                */}
                {group !== '' && (
                  <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-ink-muted">
                    {group}
                  </p>
                )}
                {rows.map((t) => (
                  <div key={t.value}>
                    <label className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-sm text-ink hover:bg-royal-tint">
                      <input
                        type="checkbox"
                        checked={picked.includes(t.value)}
                        onChange={() => togglePicked(t.value)}
                        className="mt-0.5 shrink-0"
                      />
                      <span>{t.label}</span>
                    </label>
                    {/*
                      Its own instruction, indented under the field it is
                      about. Only once ticked — thirty always-visible boxes
                      would bury the list they belong to.
                    */}
                    {picked.includes(t.value) && (
                      <textarea
                        value={notes[t.value] ?? ''}
                        onChange={(e) =>
                          setNotes((prev) => ({ ...prev, [t.value]: e.target.value }))
                        }
                        placeholder="What is wrong with this field?"
                        rows={2}
                        maxLength={1000}
                        aria-label={`What is wrong with ${t.label}`}
                        className="mb-1 ml-6 w-[calc(100%-1.5rem)] rounded-lg border border-input-border bg-white px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-royal"
                      />
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
          <span className="mt-1 block text-xs text-ink-secondary">
            {picked.length === 0
              ? 'Tick nothing and the applicant reopens the whole form. Tick fields and they are sent back just those, each with its own remark.'
              : `${picked.length} field${picked.length === 1 ? '' : 's'} selected — write what is wrong with each.`}
          </span>
        </fieldset>
      )}
      {/*
        The single box, for a return that names NO fields — the plain prose
        return that existed before the picker, and still the right shape for
        "the whole thing needs another look".

        Hidden once fields are ticked. Two boxes meaning almost the same
        thing would give the officer a choice nobody can make correctly and
        the applicant two places to read one instruction from — see the note
        on `send`, which composes the assignment's single remark out of the
        per-field ones so the timeline and the notification still read.
      */}
      {!perField && (
        <>
          <label className="mt-3 block">
            <span className="text-xs font-bold text-ink">
              {/*
                Named for the shape it belongs to. On a RETURN this box only
                draws when no field is ticked, so it is the whole-filing
                remark — and calling it "What the applicant must fix" beside
                a list of fields made it read as the fields' own box.

                Reject and Reject this permit keep their own wording: they
                have no picker above them and nothing to be confused with.
              */}
              {action === 'return' ? 'What is wrong with the whole filing' : copy.label}{' '}
              <span className="text-s-red">*</span>
            </span>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Type here…"
              rows={3}
              required
              aria-describedby={`remark-help-${action}`}
              className="mt-1.5 w-full rounded-lg border border-input-border bg-input px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-royal"
            />
          </label>
          <p id={`remark-help-${action}`} className="mt-1 text-xs text-ink-secondary">
            {copy.help}
          </p>
        </>
      )}
      {/*
        ── What would settle it, asked separately from what is wrong ────────

        Two boxes rather than one, because they are two different sentences
        and an officer given one box writes only the first. "No potable water
        connection" is a verdict; "connect to mains or file a deep-well
        permit, then apply again" is a route, and the applicant is holding a
        suspended business permit until they can follow one.

        It also does work on the OTHER side of the loop. The sheet reopens
        with every answer still in it, so an applicant can resubmit unchanged
        — this is the line that tells them what has to be different.
      */}
      {needsRemedy && (
        <label className="mt-3 block">
          <span className="text-xs font-bold uppercase tracking-wide text-ink-muted">
            What would settle it
          </span>
          <textarea
            value={remedy}
            onChange={(e) => setRemedy(e.target.value)}
            placeholder="e.g. Connect to the mains supply, or file a deep-well permit, then apply again."
            rows={2}
            required
            aria-describedby="remark-remedy-help"
            className="mt-1.5 w-full rounded-lg border border-input-border bg-input px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-royal"
          />
          <p id="remark-remedy-help" className="mt-1 text-xs text-ink-secondary">
            The applicant sees this on the form when they apply again, and their Business
            Permit stays suspended until your office approves it.
          </p>
        </label>
      )}
      {error && <p className="mt-1.5 text-xs font-medium text-s-red">{error}</p>}
      {/*
       * Why the button is off, said out loud. A disabled control with no reason
       * beside it is the officer's problem to solve by guessing.
       */}
      {blocked && (
        <p
          id={`remark-blocked-${action}`}
          aria-live="polite"
          className="mt-1.5 text-xs font-medium text-ink-muted"
        >
          {empty
            ? 'Write the reason to continue.'
            : 'Say what would settle it to continue.'}
        </p>
      )}
      {chrome === 'panel' && (
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="rounded-md bg-modal-cancel px-4 py-1.5 text-sm font-semibold text-ink underline underline-offset-2 hover:brightness-95"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={send}
            disabled={submitting || blocked}
            className={`rounded-md px-4 py-1.5 text-sm font-semibold text-white underline underline-offset-2 disabled:opacity-60 ${copy.confirmCls}`}
          >
            {submitting ? 'Working…' : copy.confirm}
          </button>
        </div>
      )}
    </>
  )

  if (chrome === 'modal') {
    return (
      <ProtoModal
        title={copy.heading}
        tone={action === 'return' ? 'blue' : 'red'}
        confirmLabel={submitting ? 'Working…' : copy.confirm}
        onCancel={onCancel}
        onConfirm={send}
        confirmDisabled={submitting || blocked}
        /*
         * The line that says WHY Confirm will not let them out yet. The body
         * already prints it for the panel; pointing the dialog's own button at
         * it means a screen-reader user hears the reason from the control they
         * are stuck on rather than having to go looking for it.
         */
        confirmDescribedBy={blocked ? `remark-blocked-${action}` : undefined}
      >
        {body}
      </ProtoModal>
    )
  }

  return <div className="rounded-xl bg-white p-4 shadow-overlay">{body}</div>
}

function ReviewSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-8 w-64" />
      <div className="rounded-sm bg-white p-8 shadow-card">
        <Skeleton className="h-4 w-80" />
        <Skeleton className="mt-3 h-7 w-96" />
        <Skeleton className="mt-6 h-11 w-full" />
        <Skeleton className="mt-3 h-11 w-full" />
        <Skeleton className="mt-3 h-11 w-full" />
      </div>
    </div>
  )
}

/** "floor_area_sqm" / "floorAreaSqm" → "Floor Area Sqm". */
function humanizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

/**
 * One office-form answer as display text, with the key whose stored value is
 * not what an officer should read.
 *
 * `certified` holds the string 'yes', which under a label reading
 * "Certification" told the officer nothing about what had been certified.
 * The applicant ticked a sentence; this is that sentence's outcome.
 */
function officeFormValueText(key: string, value: unknown): string {
  if (key === 'certified') {
    return value === 'yes' ? 'Certified correct by the applicant' : 'Not certified'
  }

  return formValueText(value)
}

/** Render an opaque office-form answer as display text. */
function formValueText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  /* A sheet's Yes/No chips store 'yes' / 'no'; print the answer, not the code. */
  if (value === 'yes' || value === 'no') return value === 'yes' ? 'Yes' : 'No'
  if (Array.isArray(value)) return value.map((v) => formValueText(v)).join(', ')
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${humanizeKey(k)}: ${formValueText(v)}`)
      .join(' · ')
  }
  return String(value)
}

const LOCATION_LABELS: Record<string, string> = {
  within: 'Within the city',
  outside: 'Outside the city',
}

/** Present fee-profile facts as labeled read-only values (absent fields skipped). */
function feeProfileFacts(profile: FeeProfile): { label: string; value: string }[] {
  const facts: { label: string; value: string }[] = []
  const put = (label: string, value: string | null | undefined) => {
    if (value) facts.push({ label, value })
  }
  const money = (n?: number) => (n == null ? null : formatMoney(n))
  const count = (n?: number) => (n == null ? null : String(n))
  put('Gross Sales (Preceding Year)', money(profile.gross_sales))
  /*
   * Item B6 is NOT put here, and that is the fix for a duplicate the client
   * found on 27 September 2026.
   *
   * `profile.capitalization` is the fee engine's working copy of the same
   * fact the business record holds as `capital_investment`, and the sheet
   * rendered BOTH under "6. Capital Investment" — two boxes, one fact,
   * inviting an officer to reconcile a figure with itself. The business
   * column is the paper's box and is drawn in the Business Operation block;
   * see the Field there.
   *
   * An earlier note here warned about a DIFFERENT duplicate — the per-line
   * capitalization the wizard dropped on 16 September 2026 — which is why
   * this one survived: the comment read as though the problem was already
   * handled.
   */
  put('Construction Cost', money(profile.construction_cost))
  put(
    '1. Business Area (sq. m.)',
    profile.floor_area_sqm == null ? null : `${profile.floor_area_sqm} sqm`,
  )
  put('2. Total No. of Employees', count(profile.employees))
  /*
   * The male/female split, printed beside the total it divides (BPLO item B2 on
   * the new form, B3 on the renewal, and CENRO's own MALE/FEMALE box). `count`
   * keeps a declared zero — "0 female employees" is an answer, and `put` would
   * drop the string "0" as falsy if this were formatted any other way.
   */
  put('2. No. of Employees — Male', count(profile.male_employees))
  put('2. No. of Employees — Female', count(profile.female_employees))
  /*
   * Item B3, and it was missing outright. The column has been filled since the
   * wizard started asking, and the figure is not decoration: the Revenue Code
   * reads it, and it is the one employee count an officer could plausibly
   * query against the barangay.
   */
  put('3. No. of Employees Residing within Malabon', count(profile.employees_in_lgu))
  put('Storeys', count(profile.storeys))
  put('Doors', count(profile.doors))
  put('Rooms', count(profile.rooms))
  put('Beds', count(profile.beds))
  put('Market Stalls', count(profile.stall_count))
  put('4. No. of Delivery Units — Motorized', count(profile.delivery_vehicles_motorized))
  put('4. No. of Delivery Units — Other', count(profile.delivery_vehicles_other))
  /*
   * Business Structure is NOT put here — it is item 10 wearing another name.
   *
   * Client, 27 September 2026: *"Why is Business Structure stated here again.
   * Check ALL FIELDS and AVOID REPETITION OF RECORDS."* `fee_profile
   * .business_structure` is MIRRORED from `businesses.registration_type` —
   * the wizard copies one into the other and compares them for equality
   * (ApplyWizard: `d.business_structure === form.registration_type`) — so the
   * sheet printed "Sole Proprietorship" under Business Operation and again
   * under "10. Form of Organization" in Business Information.
   *
   * Item 10 is the paper's box and keeps it. The mirror exists for the fee
   * engine, which needs the structure without loading the business; that is a
   * reason for the COLUMN to exist, not for the sheet to show it twice.
   */
  put('Goods Class', profile.goods_class ? humanizeKey(profile.goods_class) : null)
  put('Office Location', profile.office_location ? LOCATION_LABELS[profile.office_location] : null)
  put(
    'Warehouse Location',
    profile.warehouse_location ? LOCATION_LABELS[profile.warehouse_location] : null,
  )
  put(
    'Factory Location',
    profile.factory_location ? LOCATION_LABELS[profile.factory_location] : null,
  )
  put('Property Use', profile.property_use ? humanizeKey(profile.property_use) : null)
  put('Occupancy Group', profile.occupancy_group ? profile.occupancy_group.toUpperCase() : null)
  return facts
}

/** "24 Mabini Street" → { house: "24", street: "Mabini Street" }. */
function splitLine1(line1: string | null | undefined): {
  house: string
  street: string
} {
  const raw = (line1 ?? '').trim()
  const match = raw.match(/^(\d+\S*)\s+(.+)$/)
  if (match) return { house: match[1], street: match[2] }
  return { house: '—', street: raw }
}

/**
 * ── Why the approval confirmation is up here and the sheet is a child ───────
 *
 * Approving sets a flag and calls `reload()`, and the reload is the whole
 * difficulty: it changes the filing out from under the sheet, and the sheet
 * legitimately returns early on some of what can come back. Two of those early
 * returns used to swallow the confirmation, because the modal was the last
 * thing in the sheet's own JSX:
 *
 *  - A clearance office's approval flips the filing to `for_inspection` AND
 *    completes that office's assignment — exactly the pair the For Inspection
 *    branch keys on — so the office's own success returned before the modal was
 *    ever reached. Its confirmation was unmounted by the thing it was
 *    confirming.
 *  - `reload()` also sets `loading` back to true, so the skeleton branch above
 *    that one dropped the modal for the length of the refetch, for EVERY office
 *    including BPLO.
 *
 * BPLO only ever looked correct because its approval leaves the filing at
 * `under_review`, so once the refetch settled it landed back on the one path
 * that still drew the modal. The dialog was never surviving the state change;
 * it was being re-created after it.
 *
 * So the confirmation does not live on a branch at all. It is a sibling of the
 * whole sheet, rendered from the one return statement that every branch inside
 * `ReviewSheet` sits beneath, and `showVerification` lives beside it because
 * state is no use on a component whose render is what drops the dialog.
 *
 * This is deliberately NOT "have the For Inspection branch render it too". Two
 * copies of one dialog are two things to keep in step, and the next early
 * return added to that sheet would silently be a third place that forgets it —
 * which is precisely how this bug was written the first time. One JSX site
 * cannot drift from itself, and no `return` inside a child can escape a
 * sibling. Nothing here touches the branch conditions, so the INS-1 rule below
 * — that branch keys on whether THIS OFFICE still owes a review, never on the
 * filing's status alone — is untouched.
 */
export function ReviewPage() {
  const navigate = useNavigate()
  const portal = useAuth((s) => s.portal)
  const [showVerification, setShowVerification] = useState(false)

  return (
    <>
      <ReviewSheet onApproved={() => setShowVerification(true)} />

      {showVerification && (
        <ProtoModal
          title="VERIFICATION"
          cancelLabel="Home Page"
          confirmLabel="Tracking Page"
          /*
           * Home Page is the officer's own home, the one the rail's Home links
           * to (`portalPath(portal, '/dashboard')`, lib/nav.ts) — on this site
           * `/staff/dashboard`. It said `/dashboard`, the BUSINESS OWNER's home,
           * where a staff session does not count, so the officer was dropped on
           * the owner's sign-in page. Focus opens on this button and Escape
           * calls it too, so a key press went the same way [Rupert: "approving
           * an application sends you to the home page"].
           * e2e/approve-home-page.spec.ts.
           */
          onCancel={() => navigate(portalPath(portal, '/dashboard'))}
          onConfirm={() => navigate('/staff/queue')}
        >
          {/*
           * The dialog is the only word an officer gets that the decision
           * landed, so it says that before it asks anything. It used to open on
           * "Where would you like to go?" alone — a question about navigation,
           * not a confirmation — while behind it the screen had usually just
           * changed shape under them.
           *
           * ProtoModal supplies the rest of what a dialog owes a screen reader:
           * role="dialog", aria-modal, an accessible name taken from the title,
           * and a focus move onto the first footer button (useDialogKeyboard).
           * This copy is what is read out after that name.
           */}
          <p className="text-center text-base font-semibold text-ink">
            Approval recorded. This application has moved on from your office.
          </p>
          <p className="py-4 text-center text-base">Where would you like to go?</p>
        </ProtoModal>
      )}
    </>
  )
}

/**
 * The review sheet itself. Every early return in this function is beneath the
 * confirmation dialog rendered by `ReviewPage` above; keep it that way.
 *
 * `onApproved` is called once the API has accepted the approval, before the
 * reload that will change this component's render out from under it.
 */
function ReviewSheet({ onApproved }: { onApproved: () => void }) {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const assignmentId = Number(id)
  const { data, loading, error, reload } = useAsync(
    () => assignments.get(assignmentId),
    [assignmentId],
  )
  /*
   * ── The business permit's requirement list, for order and numbering ──────
   *
   * Fetched rather than inferred, and fetched from the same endpoint the
   * wizard reads. `documentTypes()` orders by `display_order`, so the array
   * order IS the order the applicant saw — which makes "the fourth
   * requirement" mean one thing across both screens and on the phone between
   * them.
   *
   * It also answers a second question the client asked on 16 September 2026:
   * the sheet was listing uploads against document types that had been taken
   * OFF the requirement list — Lease Contract or Land Title, Barangay
   * Business Clearance, the Cedula, a standalone Valid Government ID, the
   * Occupancy Permit — as though they were still being asked for. A code
   * absent from this list is a file the applicant really did send, against a
   * requirement that no longer exists, and the two are not the same thing.
   */
  const permitTypesRef = useAsync(() => reference.permitTypes(), [])

  const user = useAuth((s) => s.user)
  const canAssign = Boolean(user?.permissions.includes('oic.assign'))
  const canListUsers = Boolean(user?.permissions.includes('user.manage'))
  /*
   * Rejecting kills the whole application across every office, so it sits behind
   * its own permission that BPLO and admin hold and the sanitary and fire
   * reviewers do not. The button was shown to all of them: a CHO officer could
   * open the composer, type a reason, confirm, and get "You do not have
   * permission to perform this action" — having already written the thing.
   *
   * Checklist item 80 reports the other side of that fix: "no reject button in
   * some offices". Six of the eight staff roles have none — sanitary, fire,
   * zoning, OBO, CENRO and market (see api RbacSeeder). That is deliberate and
   * stays: one office cannot end another office's filing.
   *
   * What was wrong is that those six were left looking like they could only ever
   * approve. Their negative decision — Return with remarks, which is per-office,
   * requires a reason, and is recoverable — was a bare text link at the far
   * bottom of a very long sheet while Approve sat alone in the header. Both
   * decisions now sit together where the decision is made. See the report note:
   * a per-office REJECTION (as opposed to a return) has no state to live in —
   * AssignmentStatus has no such case and afterReviewProgress would stall on one
   * forever — so it is not invented here.
   */
  const canReject = Boolean(user?.permissions.includes('application.reject'))

  // Opens as a record of the filing; Edit turns on the office's own fields.
  const [mode, setMode] = useState<ReviewMode>('view')
  const [claimingForEdit, setClaimingForEdit] = useState(false)
  const [claimError, setClaimError] = useState<string | null>(null)
  async function claimForEdit() {
    if (claimingForEdit) return
    setClaimingForEdit(true)
    setClaimError(null)
    try {
      await assignments.claim(assignmentId)
      reload()
    } catch (e) {
      setClaimError(e instanceof Error ? e.message : 'Couldn’t assign it. Try again.')
    } finally {
      setClaimingForEdit(false)
    }
  }

  /*
   * ── The officer's unsaved edits ──────────────────────────────────────
   *
   * Held here and written nowhere until Save, which is the client's
   * instruction and the right shape for the act: the applicant's wizard
   * autosaves because losing a draft keystroke costs nothing, while an
   * officer rewriting a submitted declaration is making a record, and a
   * record is made on purpose.
   *
   * Keyed by the path the API takes — `tin`, `address.street`,
   * `owner.gender` — see the note on `FieldEdits` for why not by the
   * return target each box already declares.
   *
   * Up here with `mode` rather than down beside `editing`, which reads
   * better and is illegal: that line is past this component's loading
   * and error returns, so these hooks would be skipped on the render
   * where the filing has not arrived yet.
   */
  const [fieldEdits, setFieldEdits] = useState<Record<string, string>>({})
  /*
   * ── The office's own sheet, corrected in Edit mode ──────────────────────
   *
   * Client, 4 October 2026: *"edit mode for the admin side still does not
   * work. I can't edit fields."* It worked exactly as designed — Edit mode
   * turned on the For Office Use fields and nothing the applicant had
   * written — and the design was the complaint. The decision taken: an
   * office may correct the answers on the ONE sheet it issues the permit
   * for, and the server records each change by key, before and after
   * (`OfficeFormController::upsert`, `office_form.corrected_by_office`).
   *
   * Its own buffer and its own Save, not folded into `fieldEdits`: that one
   * writes the business record through `applications.updateFields`, this
   * writes a sheet through `officeForms.save`, and one button that did two
   * different writes could half-succeed. Keyed by sheet, because BPLO's
   * sheet may be beside the office's own on the same page.
   */
  const [sheetEdits, setSheetEdits] = useState<Record<string, Record<string, string>>>({})
  const [sheetSaving, setSheetSaving] = useState<string | null>(null)
  const [sheetSaveError, setSheetSaveError] = useState<string | null>(null)
  /*
   * The reason a clerical correction needs (group 2, OfficerEditRules), per
   * sheet and for the business form. Required by the server; asked for beside
   * the Save that sends it, so the officer is not told after the fact.
   */
  const [sheetReason, setSheetReason] = useState<Record<string, string>>({})
  const [fieldReason, setFieldReason] = useState('')
  const editSheet = (code: string, key: string, value: string) =>
    setSheetEdits((prev) => ({ ...prev, [code]: { ...(prev[code] ?? {}), [key]: value } }))
  async function saveSheet(code: string, saved: Record<string, unknown>) {
    const edits = sheetEdits[code]
    if (!edits || sheetSaving !== null) return
    if ((sheetReason[code] ?? '').trim() === '') {
      setSheetSaveError(editRules.data?.messages.reason ?? 'Give a short reason for this correction.')
      return
    }
    setSheetSaving(code)
    setSheetSaveError(null)
    try {
      await saveSheetCorrection(app.id, code, { ...saved, ...edits }, sheetReason[code] ?? '')
      setSheetEdits((prev) => {
        const next = { ...prev }
        delete next[code]
        return next
      })
      setSheetReason((prev) => ({ ...prev, [code]: '' }))
      reload()
    } catch (err) {
      setSheetSaveError(toApiError(err).message)
    } finally {
      setSheetSaving(null)
    }
  }
  /*
   * The three Edit-mode groups, from the one list the API enforces
   * (`App\Support\OfficerEditRules`). Until it arrives nothing is editable,
   * which is the safe direction: a lock that lifts a moment later costs
   * nothing, a box the server then refuses costs a confused officer.
   */
  const editRules = useAsync(() => fetchOfficerEditRules(), [])
  /*
   * Try again reloads the filing only. If the checklist or the edit rules
   * failed with it (3 November 2026: the API was down when the page opened),
   * they stayed failed after the filing came back, and Section C showed no
   * documents on a filing with six. Each successful load retries them.
   */
  useEffect(() => {
    if (!data) return
    if (permitTypesRef.error) permitTypesRef.reload()
    if (editRules.error) editRules.reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])
  /*
   * Every return round on the filing, fetched once for the page and shared
   * by the Return history panel and each answer's one-line note. Keyed on
   * the status so a return or a resubmission refetches it. Up here because
   * it is a hook, and the filing is not known until the loading returns.
   */
  const returnHistory = useReturnHistory(
    data?.application.id ?? null,
    data?.application.status ?? null,
  )
  /* The sheet the search walks, and the PDF buttons' in-flight state. */
  const sheetRef = useRef<HTMLDivElement>(null)
  const [formPdfBusy, setFormPdfBusy] = useState<string | null>(null)
  const [formPdfError, setFormPdfError] = useState<string | null>(null)
  /*
   * The requirement a document row's Return link pre-ticks in the composer.
   * Empty for the header's Return, which opens on nothing ticked as before.
   */
  const [returnPreset, setReturnPreset] = useState<string[]>([])
  const [savingFields, setSavingFields] = useState(false)
  const [fieldSaveError, setFieldSaveError] = useState<string | null>(null)
  const [confirmFieldSave, setConfirmFieldSave] = useState(false)

  /*
   * The barangay list, for the one answer that is a choice from the
   * city's own table rather than a value typed in. Fetched only once the
   * officer switches to Edit: every other reviewer opening this page
   * would otherwise pay for a reference call nothing draws.
   */
  const editMode = mode === 'edit'
  const barangaysRef = useAsync(
    () => (editMode ? reference.barangays() : Promise.resolve([])),
    [editMode],
  )

  /**
   * Is the applicant's filed application folded away, and for whom?
   *
   * ── It went away for everyone, and should only have gone for BPLO ─────────
   *
   * The disclosure opened closed, "every time, for every status", and the
   * client had it removed on 16 September 2026 with the reason attached:
   * *"Since we are using BPLO admin, the application must always be shown."*
   * BPLO's review IS reading the application, so the one thing the reviewer
   * came to do was behind a press.
   *
   * That reason does not carry to the five clearance offices, and on
   * 17 September the client read the absence from the sanitary seat: *"Where is
   * the hide and show thingy that we did before, which will show or hide the
   * business permit application? If this is missing too for the other offices
   * (except BPLO and super admin), please put them too."*
   *
   * A sanitary officer came to decide ONE clearance. Their own sheet and the
   * panel they record into are the work; the business permit application under
   * it is context they may or may not need. For them the fold is the whole
   * point — and the note on their clearance panel has been promising it in
   * writing the entire time it did not exist, which is how it was found.
   *
   * Keyed on `application.view_any_office`, the same flag the queue keys every
   * seat difference on: BPLO and the super admin hold it, CHO, BFP, CPDO, OBO
   * and CENRO do not. So this is one condition for all five offices rather
   * than a list of departments to keep in step.
   */
  /*
   * The SEAT alone. Whether the application is actually folded is
   * `foldsApplication` below, which adds BPLO's final-approval stage — it
   * cannot be decided here because `app` is not in scope yet, and putting a
   * status test in a constant named for a seat is how the two get confused.
   */
  const foldsFiledSheet = !user?.permissions.includes('application.view_any_office')
  /*
   * Closed on arrival, and only meaningful when it folds at all. BPLO's copy of
   * this page never reads it — `hidden` is gated on `foldsFiledSheet` — so a
   * stale `true` here could not leave BPLO's application hidden.
   */
  const [sheetOpen, setSheetOpen] = useState(false)
  /**
   * The second disclosure, for the Tax Order of Payment. Office seats only.
   *
   * Its own state and not `sheetOpen`: the client asked for *"2 hide/show bars
   * stacked"*, and two bars driven by one boolean would be one bar wearing two
   * labels — opening the application would silently open the assessment under
   * it. They are separate questions. An officer checking a fee does not want
   * 1,200 lines of registration data first, and vice versa.
   */
  const [taxOpen, setTaxOpen] = useState(false)
  const [permitPdfBusy, setPermitPdfBusy] = useState<number | null>(null)
  const [permitPdfError, setPermitPdfError] = useState<string | null>(null)

  /*
   * Three decisions now, not two. `reject` ends the whole FILING and is
   * BPLO's; `reject_permit` refuses THIS OFFICE'S permit and is every other
   * office's; `return` asks for a correction and is everybody's. See
   * `sendRemark`, which dispatches on this and nothing else.
   */
  const [popup, setPopup] = useState<
    'reject' | 'reject_permit' | 'return' | 'amend' | null
  >(null)
  /*
   * Separate from `popup`, which selects between the two REMARK composers
   * and carries a textarea with it. Approve asks a yes/no question and
   * collects nothing, so folding it into that union would give the
   * composer a third mode that renders none of its own fields.
   */
  const [confirmingApprove, setConfirmingApprove] = useState(false)
  /**
   * BPLO's ticks for a new filing's other permits — none to start with.
   * Client, 5 October 2026: "BPLO decides, no rules — but without
   * pre-ticked. Do not put reason too."
   */
  const [otherPermitIds, setOtherPermitIds] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  /*
   * The remarks that ride along with Approve or Return. The rest of FOR OFFICE
   * USE ONLY is read back from the record, so it is shown, not typed — the
   * Assessed Fee included: it is never typed by staff on any filing (Ken,
   * 6 October 2026), and the `fee/adjust` route it once saved through was
   * removed on 2026-09-06.
   */
  const [remarks, setRemarks] = useState('')

  /*
   * The RA 11032 processing category, while the officer is choosing it.
   *
   * Null means "show whatever the record says", because a reload has to be
   * able to overtake a stale local value, and a select seeded once from the payload would go on
   * showing the officer their old choice after the save that changed it.
   */
  const [tierInput, setTierInput] = useState<string | null>(null)
  const [tierSaving, setTierSaving] = useState(false)
  const [tierNote, setTierNote] = useState<string | null>(null)

  // Office-recorded issuance dates, keyed "PERMIT_CODE.field_key".
  const [issued, setIssued] = useState<Record<string, string>>({})
  const [issuedSavingCode, setIssuedSavingCode] = useState<string | null>(null)
  const [issuedNote, setIssuedNote] = useState<string | null>(null)

  // Officer assignment (oic.assign) — v2.
  const [assignTarget, setAssignTarget] = useState('')
  const [assignReason, setAssignReason] = useState('')
  const [assignBusy, setAssignBusy] = useState(false)
  const [assignNote, setAssignNote] = useState<string | null>(null)

  // Dept officers for the assign control (only fetched when both permitted).
  const { data: allUsers } = useAsync<AdminUser[]>(
    () => (canAssign && canListUsers ? admin.users() : Promise.resolve([])),
    [canAssign, canListUsers],
  )

  /*
   * /queue/:id is an ASSIGNMENT id, but application ids are what officers have
   * in hand everywhere else (notification deep links, a pasted URL, a row that
   * has since been reassigned). Rather than dying on the raw binding error, ask
   * the queue whether this number is one of our applications and bounce to its
   * real assignment; only give up when nothing matches.
   *
   * This runs only after a 404, and it is deliberately the last thing tried: the
   * queue feed is the office's entire assignment history — 2.1 MB for an admin —
   * so a mistyped URL should not be quietly pulling that down. Once /assignments
   * takes an `application_id` filter this becomes one small request instead.
   */
  const [strayId, setStrayId] = useState<'checking' | 'unresolved' | null>(null)
  const missing = Boolean(error) && toApiError(error).status === 404

  useEffect(() => {
    if (!missing) {
      setStrayId(null)
      return
    }
    let cancelled = false
    setStrayId('checking')
    assignments
      .list()
      .then((queue) => {
        if (cancelled) return
        const match = queue.find((a) => a.application.id === assignmentId)
        if (match) navigate(`/staff/queue/${match.id}`, { replace: true })
        else setStrayId('unresolved')
      })
      .catch(() => {
        if (!cancelled) setStrayId('unresolved')
      })
    return () => {
      cancelled = true
    }
  }, [missing, assignmentId, navigate])

  const backLink = (
    <Link
      to="/staff/queue"
      className="mb-1 inline-flex items-center gap-1.5 text-sm font-semibold text-royal hover:underline"
    >
      <ArrowLeftIcon size={16} />
      Back to Manage Applications
    </Link>
  )

  if (loading)
    return (
      <div>
        {backLink}
        <ReviewSkeleton />
      </div>
    )
  if (missing)
    return (
      <div>
        {backLink}
        <div className="rounded-lg bg-white px-5 py-6 shadow-card">
          <h1 className="text-base font-bold text-ink">
            {strayId === 'unresolved'
              ? 'This application is not in your queue'
              : 'Opening this application…'}
          </h1>
          <p className="mt-1.5 max-w-prose text-sm text-ink-secondary">
            {strayId === 'unresolved'
              ? 'The link points at a review that has been completed, reassigned, or removed. Open it again from Manage Applications.'
              : 'Checking your queue for the matching review.'}
          </p>
          {strayId === 'unresolved' && (
            <Link
              to="/staff/queue"
              className="mt-4 inline-flex rounded-md bg-royal px-5 py-2 text-sm font-semibold text-white hover:bg-royal-hover"
            >
              Go to Manage Applications
            </Link>
          )}
        </div>
      </div>
    )
  if (error)
    return (
      <div>
        {backLink}
        <ErrorState error={error} onRetry={reload} />
      </div>
    )
  if (!data)
    return (
      <div>
        {backLink}
        <p className="rounded-lg bg-white px-5 py-6 text-sm text-ink-secondary shadow-card">
          This assignment may have been reassigned or completed. Return to your queue.
        </p>
      </div>
    )

  const app: Application = data.application
  /*
   * A business can be removed from the register once its filings are decided,
   * and the API sends `business: null` for those — 375 of the assignments on
   * this system. The sheet is a record of what was filed and still has to open;
   * an empty ReviewBusiness leaves every field rendering its own "—" rather
   * than taking the page down. (`Application['business']` is typed
   * non-nullable, which is why the type checker never saw this.)
   */
  const rawBusiness = app.business as unknown as ReviewBusiness | null
  const businessRemoved = !rawBusiness
  const business: ReviewBusiness = rawBusiness ?? {}
  const address = business.address ?? null
  const { house, street } = splitLine1(address?.line1)
  const officerName = data.officer?.name ?? data.department.name

  /*
   * Submitted per-office form answers, split by whose sheet each one is.
   *
   * ── Read what arrives; do not filter again here ───────────────────────────
   *
   * The server filters `office_forms` on the assignment payload down to the
   * sheets this reader may see — ApplicationResource applying the same rule
   * OfficeFormController::readableCode has always applied to
   * `/applications/{id}/office-forms`: the applicant sees all,
   * `application.view_any_office` (BPLO, admin) sees all, and every other
   * reviewer sees only the permit types its own department issues. Repeating
   * that test in the browser would be a second copy of a confidentiality rule
   * that can drift from the first, and the browser is the wrong place to
   * enforce one regardless. Everything below therefore only SORTS and GROUPS.
   * Whatever is absent is absent on purpose.
   *
   * ── So the array is short, and sometimes empty ────────────────────────────
   *
   * A sanitary officer on a seven-office filing receives ONE sheet, not seven.
   * BPLO's own BUSINESS permit type carries no office form at all, so BPLO
   * receives every sheet and none of them is its own — `ownOfficeForms` is
   * legitimately empty there. Nothing below may assume a one-to-one with
   * `app.permit_types`, which is the filing's list and is shared by every
   * office on it.
   */
  const ownOfficeForms = (app.office_forms ?? []).filter(
    (f) => f.department_code === data.department.code,
  )
  /**
   * The other offices' sheets — and only the ones actually filled in.
   *
   * ── The bug this `form_saved` check fixes ────────────────────────────────
   *
   * Reported 16 September 2026 against a filing at For Approval:
   * section D showed CHO, BFP, OBO and CENRO "form answers" for clearances the
   * applicant had not applied for, let alone answered. Application Date
   * 2026-09-16, Application Type New, Workers Requiring Health Certs None.
   *
   * None of that was the applicant's. `office_forms` carries an entry for
   * every form-bearing permit type on the filing whether or not a sheet has
   * been saved, with the DERIVED answers filled in — deliberately, because a
   * routed office that opened its filing and saw only the BPLO form could not
   * tell a gap in the paperwork from a bug (the CENRO report of 9 September).
   * That fix shipped `form_saved` alongside it for exactly this reason: a
   * sheet of derived-only answers looks identical to one somebody filled in,
   * and the screen has to be able to say which.
   *
   * The reviewer's OWN sheet uses it already and says "Not filled in yet" —
   * see ownOfficeForms below. Section D never asked, so it presented seeds as
   * answers, and at For Approval every one of them is a seed: the
   * clearance stage does not open until the first payment clears.
   *
   * An unfilled sheet belonging to ANOTHER office is not context, it is noise.
   * Its own reviewer needs to see it blank; BPLO reading the application does
   * not, and showing it invites a decision on answers nobody gave.
   */

  /*
   * `ownPermit` — the reader's own permit, which picked the progress rail's
   * view — went with the rail on 19 October 2026. The status chip reads the
   * office's own permit from `data.clearance` instead (see `statusChip`).
   */

  /**
   * What a return on THIS sheet could be about.
   *
   * Two sources, both already on the page, and both keyed the way the applicant
   * side keys them:
   *
   *  - the office's own CHECKLIST rows, by `document_types.code` — the codes
   *    `ZoningRequirements` and `CecRequirements` mint and that
   *    `RequirementsChecklist` uploads into. Only the rows that take a file:
   *    pointing at a `carried` row would send the applicant to the business
   *    permit documents, which this return cannot reopen, and at the `sheet`
   *    row would mean "the form itself", which is what a return already means.
   *  - the office's own ANSWERS, by their form key, labelled with
   *    `humanizeKey` — the same words the read-only sheet prints above each
   *    value, so the officer picks what they are looking at.
   *
   * BPLO gets an empty list and no control. Its return reopens the whole
   * application rather than one office's sheet, so there is no row on the
   * applicant's clearance card to mark — see the note in `returnAssignment`
   * about the gap that leaves.
   */

  /** Hand over one clearance certificate as a PDF. */
  async function downloadCertificate(certificate: Permit) {
    setPermitPdfBusy(certificate.id)
    setPermitPdfError(null)
    try {
      await permits.pdf(certificate.id, `${certificate.permit_number}.pdf`)
    } catch (err) {
      /*
       * Said on screen rather than swallowed. This is a Bearer blob download,
       * so a failure is silent in the UI — no navigation, no broken tab — and
       * an officer who pressed Download and got nothing would press it again.
       */
      setPermitPdfError(toApiError(err).message)
    } finally {
      setPermitPdfBusy(null)
    }
  }

  /**
   * Open one clearance certificate in a tab — reading it, not filing it.
   *
   * Download alone was the wrong reduction. The client: *"Why only Download?
   * Should have View too."* Right: an officer about to issue a permit wants to
   * LOOK at the five certificates, and making them save five PDFs to a
   * downloads folder to do that is a filing cabinet where a window was needed.
   *
   * The reason it was Download-only is that `/permits/{id}/pdf` needs the
   * Bearer token, so an ordinary link or `window.open` on the URL answers 401.
   * `permits.viewPdf` fetches the blob and points a tab at it, which is what
   * documents, message attachments and payment receipts already do.
   *
   * The tab is opened BEFORE the await, on purpose: by the time the fetch
   * resolves the click gesture has expired and the popup blocker eats a
   * `window.open`. Closed again on failure, or the officer is left staring at
   * a blank window with the error on the page behind it.
   */
  async function viewCertificate(certificate: Permit) {
    const tab = window.open('', '_blank')
    setPermitPdfBusy(certificate.id)
    setPermitPdfError(null)
    try {
      await permits.viewPdf(certificate.id, tab)
    } catch (err) {
      tab?.close()
      setPermitPdfError(toApiError(err).message)
    } finally {
      setPermitPdfBusy(null)
    }
  }

  /**
   * Is this BPLO looking at its SECOND act — the one that issues the permit?
   *
   * ── Why final approval is a different screen from the first read ──────────
   *
   * BPLO approves twice and the two acts want different things in front of
   * them. The first is reading the form: the application IS the work, which is
   * why the client had the disclosure removed for BPLO — *"Since we are using
   * BPLO admin, the application must always be shown."*
   *
   * The second is issuing the Business Permit on the strength of five other
   * offices' certificates. The client, 17 September 2026: *"the only purpose of
   * Final Approval was to check if all clearance permits are done."* Nearly —
   * and the part that matters is that the check is already GUARANTEED:
   * `refreshReadiness` moves a filing into For Final Approval only when no
   * required clearance is outstanding and walks it back out if one stops being
   * approved, and `approveOverall` re-checks it before issuing anything. So
   * BPLO is never looking at a row where the five are not done, and a screen
   * built to verify that would be verifying something that cannot be false.
   *
   * What BPLO cannot do today is READ those certificates. `app.permits` was
   * never rendered on this sheet, though the payload has carried them all along
   * (visibility-filtered, so BPLO sees every one) and `/permits/{id}/pdf` has
   * existed since v2. The evidence BPLO signs against was the one thing the
   * signing screen did not show.
   *
   * So at this stage, and only at this stage, BPLO gets the clearances leading
   * and the application folded — the shape the offices already have, for the
   * same reason: it is context, not the work.
   */
  const bploFinalApproval = !foldsFiledSheet && app.status === 'for_final_approval'

  /**
   * May BPLO READ the clearance certificates on this sheet?
   *
   * Deliberately wider than `bploFinalApproval`, and separate from it, because
   * the two answer different questions. That flag drives the LAYOUT — clearances
   * leading, application folded, return targets aimed at permits — and belongs
   * to the moment BPLO is being asked to act.
   *
   * This one is about evidence, and evidence outlives the act. Since
   * 18 September 2026 a new filing never stands at For Final Approval: the fifth
   * clearance issues the Mayor's Permit outright. Gated on that status alone,
   * the certificates block — the thing built precisely because "the evidence
   * BPLO signs against was the one thing the signing screen did not show" —
   * disappeared from every new filing in the register, including the approved
   * ones an officer opens to audit exactly that evidence.
   *
   * So `approved` is included and the flags are kept apart. Widening
   * `bploFinalApproval` instead would have folded the application away and
   * re-aimed the Return control on finished filings, which is a layout decision
   * dressed up as a reading permission.
   */
  const bploReadsClearances =
    !foldsFiledSheet && (app.status === 'for_final_approval' || app.status === 'approved')

  /**
   * Is the applicant's filed application folded on THIS sheet?
   *
   * Two instructions, both honoured, neither overriding the other:
   *
   *  - An office's review folds it. Their work is one clearance; the business
   *    permit application is context.
   *  - BPLO's FIRST approval does not. *"Since we are using BPLO admin, the
   *    application must always be shown"* — reading the form IS that act.
   *  - BPLO's SECOND approval does. Issuing the permit rests on five
   *    certificates, not on re-reading a form BPLO already approved, and the
   *    client's own framing of the stage is that it is about the clearances.
   *  - An AMENDMENT does, since 28 September 2026. It is BPLO's own review,
   *    so the second rule above would have kept it open — but the premise of
   *    that rule is that reading the form IS the act, and here it is not.
   *    The act is reading three or four "now X, asked for Y" rows against
   *    the affidavit and the supporting documents. The unchanged fifty
   *    answers are context exactly as they are for a clearance office, and
   *    printing them above the decision buries the rows the decision is
   *    about. Client: *"is it still good to show ALL BUSINESS DETAILS even
   *    though this is just for amendment?"*
   *
   * The Tax Order of Payment follows the same line, which is why it is one
   * constant: where the application is folded, the assessment is a second bar
   * beside it; where it is open, the assessment sits in FOR OFFICE USE ONLY
   * where the paper puts it.
   */
  const foldsApplication =
    foldsFiledSheet || bploFinalApproval || app.application_type === 'amendment'

  /**
   * The clearances this permit rests on, as rows the officer can act on.
   *
   * Assembled from three places because no one of them has the whole story:
   *
   *  - `permit_types` — the pivot, which is the authoritative "is it
   *    approved" and carries `decided_at`.
   *  - `permits` — the issued certificate, which is what View and Download
   *    open. A clearance can be approved with no certificate row on an old
   *    filing, so the buttons are conditional rather than assumed.
   *  - `inspections` — the visit's result, matched by department, which is
   *    the other half of what an office's approval means on a permit that
   *    requires one.
   *
   * ── Whatever the filing carries, not "the five" ───────────────────────────
   *
   * `isRequiredClearance` is the server's own predicate and it is not always
   * five rows: a renewal carries exactly the permits the applicant ticked — a
   * shop renewing its Sanitary Permit alone carries one — and
   * `approveOverall`'s own note says such a filing may have no business-permit
   * row to issue at all. So the block counts what is there and is titled from
   * the data. Hardcoding "5 clearance permits" would misdescribe every renewal.
   *
   * The outcome permit is excluded: the Business Permit is what this approval
   * ISSUES, not something it rests on, and listing it as evidence for itself
   * would be circular.
   */
  /* Permit code → issuing office code, from the reference list already loaded. */
  const officeOf = new Map((permitTypesRef.data ?? []).map((t) => [t.code, t.department?.code]))

  const restsOn = (app.permit_types ?? [])
    .filter((pt) => pt.code !== 'BUSINESS' && pt.is_required)
    .map((pt) => ({
      permit: pt,
      certificate: (app.permits ?? []).find((c) => c.permit_type.code === pt.code) ?? null,
      /*
       * Matched through the permit type's ISSUING OFFICE, because an inspection
       * names its department and not the permit it is for. The mapping comes
       * from the reference list this page already loads.
       *
       * Highest id wins, mirroring Inspection::scopeCurrentPerDepartment: a
       * failed visit stays on the record and a re-inspection is a new row, so
       * the office's standing is the latest of them and not the first.
       */
      inspection:
        (app.inspections ?? [])
          .filter(
            (i) => i.department?.code !== undefined && i.department.code === officeOf.get(pt.code),
          )
          .sort((x, y) => y.id - x.id)[0] ?? null,
    }))

  /*
   * The clearances BPLO is RELYING on rather than reading off this filing.
   *
   * `restsOn` above can only see what the filing carries, and on a January
   * renewal of the business permit alone that is nothing: a clearance still in
   * date is not renewed, so it is not ticked and never attached. These come off
   * the business instead — see `ClearanceStanding` on the API side.
   *
   * Anything already on the filing is dropped, because `restsOn` shows it in
   * full. Null means the reader is not BPLO or the super admin, and gets
   * nothing here at all.
   */
  const carriedClearances = (app.clearance_standing ?? []).filter((row) => !row.on_this_filing)
  /*
   * Only `missing` and `expired` count. An `expiring` certificate is valid
   * today and the Business Permit will outlive it — that is worth a line, not
   * an alarm — and calling it a gap would put a warning on nearly every renewal
   * filed in the two months before a clearance comes round.
   */
  const carriedGaps = carriedClearances.filter(
    (row) => row.state === 'missing' || row.state === 'expired',
  ).length

  /**
   * Section C, as things BPLO can send the filing back about.
   *
   * From what the applicant ACTUALLY UPLOADED — `app.documents` — not from
   * the permit type's requirement list. Client, 29 September 2026: *"only put
   * there what is submitted by the applicant ... if the applicant did not
   * submit their TIN, how come can the admin return the TIN?"*
   *
   * The first attempt listed every requirement on the permit type, which
   * offered a new filing's officer a renewal's VAT returns. Filtering that
   * list by its conditional `context` tokens would have worked and would have
   * meant a second copy of the wizard's evaluator; reading the uploads needs
   * no rules at all, and answers the stricter question the client asked.
   *
   * Bare `document_types.code`, not a `form:` code: `remarks_target` already
   * carries document codes for the office sheets, and `targetsInclude`
   * already matches on them.
   *
   * Deduplicated by code: Other Requirements is repeatable, so one document
   * type can hold several files and must appear once.
   */
  const documentTargets = [
    ...new Map(
      app.documents.map((d) => [
        d.document_type.code,
        {
          value: d.document_type.code,
          label: d.document_type.name,
          group: 'C · Documentary Requirements',
        },
      ]),
    ).values(),
  ]

  const returnTargets = [
    ...ownOfficeForms.flatMap((form) => {
      const meta = officeFormMeta(form.permit_type_code)
      // The paper's own two halves, named as the paper names them.
      const answerGroup = meta?.title ?? 'This office’s form'
      const documentGroup =
        form.permit_type_code === 'CEC'
          ? 'Requirements for Application'
          : 'Checklist of Requirements'

      return [
        /*
         * The answers first, because that is the order the paper asks —
         * the questions, then the checklist stapled behind them.
         */
        ...Object.keys(form.form_data ?? {})
          /*
           * Not every key is a question. `authorized_representative_source`
           * records which control the name came from, and the client read
           * it straight off this list as "Authorized Representative
           * Source" — an office being offered the chance to return a
           * filing about a field the applicant has never seen.
           */
          .filter((key) => !OFFICE_FORM_INTERNAL_KEYS.includes(key))
          /*
           * Nor is an answer the API writes itself (`OfficeFormAnswers::derive`).
           * The applicant cannot change it, so returning the filing over one
           * asks for a fix nobody can make. 5 October 2026.
           */
          .filter((key) => !officeFormKeyIsDerived(form.permit_type_code, key, form.form_data))
          .sort(
            (a, b) =>
              officeFormFieldRank(form.permit_type_code, a) -
              officeFormFieldRank(form.permit_type_code, b),
          )
          .map((key) => ({
            value: key,
            /*
             * The paper's wording, not the key's. `humanizeKey` gave
             * "Total Floor Area Sqm" for a box CPDD prints as "Floor Area
             * to be Utilized (sq. m.)", so an officer reading down the
             * form could not find the row they wanted to tick.
             */
            label: officeFormFieldLabel(form.permit_type_code, key),
            group: answerGroup,
          })),
        /*
         * Every documentary row, carried ones included.
         *
         * This asked for `source === 'upload'`, which left the TCT, the
         * DTI/SEC certificate and the location sketch off the list —
         * correctly at the time, since a carried row had no slot and
         * nothing to send back to. They have one as of 30 September 2026,
         * so an office can ask for a better copy of any of them.
         *
         * The `sheet` row is still excluded: it IS the form, and "return
         * the form" is what ticking nothing already means.
         */
        ...(form.requirements ?? [])
          /*
           * Not a row carried from the Business Permit application (TCT, tax
           * declaration, DTI/SEC, sketch …). Those belong to BPLO's form, and
           * only BPLO returns them. Client, 5 October 2026: *"you SHOULD NOT
           * BE ABLE TO RETURN ANY FIELDS THAT ARE INCORPORATED FROM THE
           * BUSINESS PERMIT APPLICATION when you are using the other permits'
           * office admins."*
           */
          .filter((row) => row.source !== 'sheet' && row.source !== 'carried' && row.code !== null)
          .map((row) => ({
            value: row.code as string,
            label: row.label,
            group: documentGroup,
          })),
      ]
    }),
    /*
     * ── BPLO's targets at Final Approval are the CLEARANCES ─────────────────
     *
     * BPLO has no office form of its own, so `ownOfficeForms` is empty and the
     * dropdown above gives it nothing. At Final Approval what it is reading is
     * five uploaded certificates, and the client asked for the Return feature
     * to work there: *"This is subject to Return by the admin. Apply here what
     * you did with our Return feature in the new application part of our
     * system."*
     *
     * So the target carries a PERMIT TYPE CODE rather than a document code, and
     * `WorkflowService::returnAssignment` reads it to send back that one
     * clearance instead of the whole filing. Both kinds of pointer share one
     * column because both answer one question — which thing is this about — and
     * a second column would need every reader to know which to look in.
     *
     * Only on a renewal, and only at this stage. On a new filing the five
     * clearances are worked by their own offices, each of which can return its
     * own; BPLO pointing at one there would be reaching across a boundary
     * `ApplicationVisibility` exists to hold.
     */
    ...(bploFinalApproval && app.application_type === 'renewal'
      ? restsOn
          .filter(({ permit }) => permit.mode === 'upload')
          .map(({ permit }) => ({ value: permit.code, label: permit.name }))
      : []),
    /*
     * ── BPLO's targets before payment are the FORM's own fields ────────────
     *
     * Client, 24 September 2026: *"allow me to choose a field that the
     * business owner will have to comply to. Then, I should also put a reason
     * why."*
     *
     * Until now this whole list was empty in BPLO's seat on a new filing:
     * `ownOfficeForms` is empty because BPLO has no sheet of its own, and the
     * clearance branch above only fires on a renewal at Final Approval. So the
     * one office that returns the MAIN FORM — the fifty-question one — was the
     * only one that could not say which part of it was wrong.
     *
     * Offered whenever BPLO's return would go to `returnMainForm`, which is
     * every BPLO return except the renewal-clearance case above. The two lists
     * can appear together at Final Approval on a renewal, and should: BPLO is
     * reading five certificates AND the form behind them, and either can be
     * the thing that is wrong.
     */
    /*
     * Only the fields the applicant ANSWERED — `answered_targets` from the
     * API. A field they left blank was never their answer to correct, and a
     * missing TIN is chased by its own requirement at approval rather than by
     * returning the whole filing. Client, 29 September 2026: *"if the
     * applicant did not submit their TIN, how come can the admin return the
     * TIN?"*
     *
     * Sections are kept whatever the payload says: they are steps rather than
     * single values, and `answered_targets` only speaks for scalars.
     */
    ...(canReject
      ? MAIN_FORM_RETURN_TARGETS.filter(
          (t) => t.kind === 'section' || (app.answered_targets ?? []).includes(t.value),
        )
      : []),
    /*
     * Section C, one row per requirement THIS filing was asked for — see
     * `documentTargets`. Offered alongside the form fields and on the same
     * condition: it is BPLO reading Section C, and the five offices read
     * their own sheets' checklists instead (the first block above).
     */
    ...(canReject ? documentTargets : []),
  ]

  /**
   * The itemized assessment, written once and placed in one of two positions.
   *
   * ── Why the position depends on the seat ──────────────────────────────────
   *
   * BPLO gets it inside FOR OFFICE USE ONLY, where the paper puts it and where
   * the office that RAISES the assessment expects to find it, beside the
   * assessed-fee box and the issuance dates it sits with on the form.
   *
   * A clearance office gets it as a second collapsible block directly under
   * the business permit application, on the client's instruction of
   * 17 September 2026: *"add a Hide or Show too for the Tax Order of Payment,
   * similar to the view of application form for business permit. Rearrange the
   * tax order of payment too, put it below the BP appl. form. This means 2
   * hide/show bars stacked."*
   *
   * That is the same reasoning as the application's own fold. The assessment
   * covers all six permits and is BPLO's to raise; a sanitary officer needs it
   * occasionally — to see what their clearance was charged — and never as the
   * first thing on the page. Two collapsed bars is the shape of "here is the
   * context, ask for it when you want it".
   *
   * One JSX value rather than two copies of the markup: the block has a total
   * row whose formatting has to match the breakdown above it, and two copies is
   * how the peso sign ends up on one of them.
   */
  const taxOrderBlock =
    (app.fee_assessment?.line_items?.length ?? 0) > 0 ? (
      <div className="mt-2 rounded-lg border border-line bg-white px-4 py-3">
        <p className="text-[11px] font-bold uppercase tracking-wide text-royal">
          Tax Order of Payment
        </p>
        {/*
          BPLO's warning, about BPLO's bill. A clearance office is sent only its
          own permit's lines (ApplicationResource::feeAssessmentFor, Ken,
          6 October 2026), which never carry the business tax — so on its seat
          the absence says nothing.
        */}
        <div className="mt-2">
          <TaxOrderBreakdown fee={app.fee_assessment} showCitations />
        </div>
        <div className="mt-2 flex items-baseline justify-between border-t border-ink/40 pt-2 text-base font-bold text-ink">
          <span>Total Amount</span>
          <span className="tnum">{formatMoney(app.fee_assessment?.total_amount)}</span>
        </div>
      </div>
    ) : null

  /**
   * The Hide/Show bar for the Tax Order of Payment, for whichever seat.
   *
   * A function rather than two copies of the markup: the offices got this
   * on 17 September 2026 and BPLO on the 27th, and the one thing that must
   * not happen is the two drifting apart again.
   *
   * `buttonCls` is the only difference between them, and it is cosmetic —
   * BPLO's copy sits inside FOR OFFICE USE ONLY and takes that panel's
   * border so it does not read as a foreign card dropped into it.
   */
  const taxOrderFold = (buttonCls: string) =>
    taxOrderBlock && (
      <>
        <div id="review-tax" className="mt-3">
          <button
            type="button"
            onClick={() => setTaxOpen((open) => !open)}
            aria-expanded={taxOpen}
            aria-controls="tax-order-of-payment"
            className={buttonCls}
          >
            <span
              className={`shrink-0 text-royal transition-transform ${taxOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            >
              <ChevronDownIcon size={18} />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-bold text-ink">
                {taxOpen ? 'Hide the Tax Order of Payment' : 'Show the Tax Order of Payment'}
              </span>
              {/*
                The line under this label — "Every office's fees on this
                filing, itemised against the Revenue Code — ₱X in total.
                Nothing in here is editable." — went on 6 October 2026 (Ken:
                no descriptions on Manage Applications). The total is the
                Assessed Fee in For Office Use Only.
              */}
            </span>
          </button>
        </div>
        <div id="tax-order-of-payment" hidden={!taxOpen}>
          {taxOrderBlock}
        </div>
      </>
    )

  /**
   * Every sheet this reader holds, own office first.
   *
   * Unfiltered on purpose: this feeds the reviewer's own-office block, which
   * SHOULD draw an unsaved sheet — blank, and labelled as such.
   */
  const officeForms = [
    ...ownOfficeForms,
    ...(app.office_forms ?? []).filter((f) => f.department_code !== data.department.code),
  ]
  /**
   * The uploads, split by whether the requirement still exists.
   *
   * `rank` is the position the applicant saw — the index within the business
   * permit's `document_types`, which the API orders by `display_order`. A
   * code that is not in that list is a file sent against a requirement since
   * removed; it stays visible, because the applicant really did send it and
   * hiding a submitted document would be the worse error, but it is shown
   * apart rather than numbered in among the live ones.
   *
   * While the reference request is in flight the map is empty, so everything
   * lands in `retired` for a moment. That is why the retired block says what
   * it is rather than asserting anything about the filing — and why the
   * numbered list simply appears once the order is known, instead of
   * renumbering under the reader.
   */
  const requirementRank = new Map<string, number>(
    (permitTypesRef.data ?? [])
      .find((t) => t.code === 'BUSINESS')
      ?.document_types?.map((dt, index) => [dt.code, index]) ?? [],
  )
  /**
   * When this filing was last handed back to the applicant, in epoch ms.
   *
   * The LATER of two, because two different offices hand it back and each
   * records it somewhere else: BPLO returns the FILING, which moves the
   * application's status and lands in `status_history`; one of the five
   * offices returns its own PERMIT, which never touches that status and is
   * stamped on the pivot as `clearance.returned_at`. Reading one alone
   * would leave the other office's sheet unable to mark anything.
   *
   * Null on a filing that has never been back, which is most of them — and
   * then nothing is a re-upload, which is correct rather than unknown.
   */
  const lastHandback = (() => {
    const moments = [
      ...(app.status_history ?? [])
        .filter((h) => h.to_status === 'returned' && h.created_at)
        .map((h) => Date.parse(h.created_at)),
      ...(data.clearance?.returned_at ? [Date.parse(data.clearance.returned_at)] : []),
    ].filter((t) => !Number.isNaN(t))

    return moments.length > 0 ? Math.max(...moments) : null
  })()

  /*
   * ── Newest first WITHIN each requirement, and marked ─────────────────
   *
   * `documents.upload` appends rather than replaces, so a requirement the
   * applicant answered twice has two rows with the same name. This sorted
   * on `requirementRank` alone until 29 September 2026, which orders the
   * requirements against each other and says nothing about copies of one:
   * they came out in payload order, and the officer opening the first of
   * three found whichever the database happened to return — quite possibly
   * the copy their own office had just refused.
   *
   * `id` breaks a tie on `created_at`, which two uploads in the same second
   * will give. Ids ascend, so the higher one is the later.
   */
  /*
   * Without the checklist (its request failed) nothing can be told apart as
   * retired, so every upload is listed rather than none.
   */
  const rankKnown = requirementRank.size > 0
  const askedFor = app.documents
    .filter((d) => !rankKnown || requirementRank.has(d.document_type.code))
    .sort((a, b) => {
      const byRequirement =
        (requirementRank.get(a.document_type.code) ?? 0) -
        (requirementRank.get(b.document_type.code) ?? 0)
      if (byRequirement !== 0) return byRequirement

      const byDate = Date.parse(b.created_at) - Date.parse(a.created_at)

      return Number.isNaN(byDate) || byDate === 0 ? b.id - a.id : byDate
    })

  /*
   * ── One group per requirement, newest copy first ─────────────────────────
   *
   * `askedFor` is already sorted requirement-then-newest, so the first file
   * seen for a code IS its current copy and the rest are its history, in
   * order. Built as groups rather than marked rows because Section C is a
   * checklist: three rows named "Proof of Business Registration" cannot be
   * counted, however they are badged.
   */
  const requirementGroups = askedFor.reduce<RequirementGroup[]>((groups, doc) => {
    const code = doc.document_type.code
    const existing = groups.find((g) => g.code === code)

    if (existing) {
      existing.earlier.push(doc)

      return groups
    }

    groups.push({
      code,
      current: doc,
      earlier: [],
      /*
       * Said of the CURRENT copy only. An earlier copy that also postdates
       * the return is still an earlier copy — the officer is being pointed
       * at the one answer they have to read, not at everything recent.
       */
      resubmitted: lastHandback !== null && Date.parse(doc.created_at) > lastHandback,
    })

    return groups
  }, [])

  const feeProfile = app.fee_profile ?? null
  const feeFacts = feeProfile ? feeProfileFacts(feeProfile) : []

  /**
   * Section B's facts in the order MCG-BPLO-FO-001 prints them.
   *
   * `feeProfileFacts` builds in the order the FEE ENGINE cares about, which
   * is not the paper's — so the sheet read 6, 1, 2, 2, 3 before this, and
   * the client reported it. Sorted on the number the label already carries
   * rather than on a second list of positions, which would be one more thing
   * to keep in step with the labels.
   *
   * Unnumbered facts — Gross Sales, Business Structure, Storeys, the three
   * location questions — keep their original order and follow the numbered
   * ones. They are not part of B1-B8, and slotting them between items would
   * break the ascent the numbers exist to provide.
   */
  const orderedFeeFacts = [...feeFacts].sort((a, b) => {
    const numberOf = (label: string) => {
      const m = /^(\d+)\./.exec(label)

      return m ? Number(m[1]) : Number.POSITIVE_INFINITY
    }

    return numberOf(a.label) - numberOf(b.label)
  })
  const feeLines = feeProfile?.lines ?? []
  const feeFlags = feeProfile?.flags ?? []
  /*
   * `hasFeeDeclaration` went with the section it gated. There is no "Fee
   * Declaration" on MCG-BPLO-FO-001, so its contents are placed where the
   * paper puts them and each block asks whether it has anything of its own.
   */

  const rejected = app.status === 'rejected'
  const approvedHere = ['approved', 'completed'].includes(data.status.toLowerCase())
  /*
   * BPLO acts TWICE on one assignment row, and this read the first act as the
   * end of both.
   *
   * The flow gives BPLO the form before payment and the final signature after
   * every permit is approved. Both go through the same assignment, and
   * `completeAssignment` stamps `status = completed` and `completed_at` on the
   * first — so by the time a filing reached For Final Approval, every clause
   * below was already true. The Mode control was replaced by a static
   * "Approved" and no Approve button was drawn: the Final Approval tab served
   * an openable row leading to a screen that could not act on it, and no filing
   * could ever reach `approved`. The API was willing throughout —
   * `approveAssignment` maps `for_final_approval` onto `approveOverall`.
   *
   * So a filing standing at For Final Approval is never "decided", whatever the
   * row says. Keyed on the APPLICATION's status rather than the row, because
   * the row cannot tell BPLO's two acts apart — the same root cause as BPLO's
   * recorded turnaround covering the whole filing's lifetime. Giving the second
   * act its own assignment row would fix both at once, and is a larger change
   * than this screen.
   */
  const owesFinalApproval = app.status === 'for_final_approval'
  const decided = !owesFinalApproval && (rejected || approvedHere || Boolean(data.completed_at))

  /*
   * ── Somebody else's case is read-only, and the sheet has to say so ────────
   *
   * The Officer-in-Charge rule is enforced on the server: approve, return,
   * checks and classify are all refused to anyone but the holder. This screen
   * did not know about it. An officer opening a colleague's filing was handed
   * the full sheet — Approve, Return to applicant, Reject, the compliance
   * checklist, the RA 11032 category picker — and every one of them answered
   * 403 on press. A control that exists only to refuse is worse than no
   * control: it reads as the product being broken rather than as the case
   * being somebody else's.
   *
   * `can_act` is the server's own answer, not an id comparison repeated here,
   * and it is true on an UNHELD case too — acting on one claims it, which is
   * the rule AssignmentController::authorizeHolder applies. So the sheet stays
   * fully workable for a case nobody has taken, exactly as before.
   *
   * Undefined means an older payload; treated as allowed, because refusing
   * every officer on a stale response would be a worse failure than the one
   * this prevents.
   */
  const heldByAnother = data.can_act === false
  const holderName = data.officer?.name ?? null
  /*
   * ── Edit is the assigned officer's alone (20 October 2026) ───────────────
   *
   * Client: "How am I able to access the Edit mode of an application if this
   * was NOT assigned to me in the first place. Please FIX." An unheld case
   * used to open Edit to the whole office, on the rule that acting on it
   * claims it. Editing a declaration is not a step that should claim a case
   * by accident, so Edit now waits for Assign to Me, and the API refuses an
   * edit from anyone but the holder (BusinessController, OfficeFormController).
   */
  const heldByMe = data.officer !== null && data.officer?.id === user?.id

  /*
   * What is still outstanding on a paid filing that has not qualified for final
   * approval, as a phrase, or null when nothing is.
   *
   * Both halves come from the payload — the clearances from `permit_types`, the
   * requirements from the count the API now sends — so the sentence cannot
   * drift from the rule `refreshReadiness` applies. `open_requirements` is
   * optional on the wire; an older payload omits the clause rather than
   * claiming zero.
   *
   * ── Who is told, and about which filings ──────────────────────────────
   *
   * Narrowed twice on 30 September 2026, both times because the banner was
   * describing an act that was not going to happen.
   *
   * It was gated on the filing's status alone, so the five clearance
   * offices were shown it as well — told that a decision which is not
   * theirs to make is not ready, on a sheet where they have work of their
   * own still open. The client reported it from the zoning seat.
   *
   * And on a NEW application nobody signs at the end at all: the Business
   * Permit is released the moment the last clearance lands. The clearances
   * block further down says the same thing in its own note. So the banner
   * was naming a step that does not exist and then reporting that it had
   * not been reached.
   *
   * What is left is the case it was written for: BPLO, on a renewal,
   * looking at a filing that has stopped moving and wanting to know why
   * there is no Approve button.
   */
  const notReadyToSign = (() => {
    if (! isGatheringOtherPermits(app)) return null
    // An office's sheet folds the filed application away; BPLO's does not.
    // That is the nearest thing this screen has to "am I BPLO", and it is
    // already the flag the rest of the sheet branches on.
    if (foldsFiledSheet) return null
    if (app.application_type !== 'renewal') return null

    const permits = otherPermitProgress(app.permit_types)
    const openPermits = permits.total - permits.approved
    const openRequirements = app.open_requirements ?? 0

    const parts: string[] = []
    if (openPermits > 0) {
      parts.push(`${openPermits} of ${permits.total} other permit${permits.total === 1 ? '' : 's'} still open`)
    }
    if (openRequirements > 0) {
      parts.push(`${openRequirements} Other Requirement${openRequirements === 1 ? '' : 's'} still open`)
    }

    // A filing at this status with nothing outstanding is a state readiness
    // would have moved on; saying "waiting on nothing" would be worse than
    // saying nothing, so the banner stays away.
    return parts.length > 0 ? parts.join(' and ') : null
  })()

  /*
   * A filing the owner cancelled is read-only too, as the API refuses its
   * edits [Ken, 5 October 2026]. Kept apart from `decided`, which also picks
   * the Approved/Rejected heading, and a cancelled filing is neither.
   */
  const withdrawn = app.status === 'cancelled'
  // A decided review is a record for good: there is nothing left to change.
  const editing = mode === 'edit' && !decided && !withdrawn && !heldByAnother && heldByMe

  /*
   * The applicant's own rule for each edited field, run as it is typed.
   * `editFieldError` reaches the wizard's `scalarFieldRule` where the
   * field has one, so a TIN is refused here exactly as it was refused
   * when it was first asked for — the client's instruction that these
   * carry the rules of their counterparts.
   */
  const fieldEditErrors: Record<string, string> = {}
  for (const [key, value] of Object.entries(fieldEdits)) {
    const failed = editFieldError(key, value)
    if (failed !== undefined) fieldEditErrors[key] = failed
  }
  const fieldEditsDirty = Object.keys(fieldEdits).length > 0
  /** Anything typed in Edit mode and not yet written, in either buffer. */
  const unsavedEdits = fieldEditsDirty || Object.keys(sheetEdits).length > 0
  const fieldEditsValid = Object.keys(fieldEditErrors).length === 0

  /*
   * Does THIS OFFICE still owe a paperwork review on this filing?
   *
   * The one predicate this screen and the queue tabs both branch on, named
   * once so it cannot be spelled two different ways in two places. It is
   * `decided` read from the other end: this office's assignment is completed
   * (or the filing was rejected out from under it) versus pending, in_progress
   * or returned, which are the three AssignmentStatus cases that still want a
   * decision from the officer sitting here.
   *
   * Deliberately says nothing about the FILING's status. That is the whole
   * lesson of INS-1 below.
   */
  const owesReview = !decided

  /*
   * ── The RA 11032 processing category ──────────────────────────────────────
   *
   * The client: "In the average processing time, since it categorizes
   * applications into simple, complex, and highly technical, allow all office
   * admins to set the application category during their edit mode when trying
   * to approve the application." And then: "On the admin side, choosing the
   * Application category must be required. The admin must not approve the
   * application unless an Application category is chosen."
   *
   * ── Why this is computed HERE, above the For Inspection early return ───────
   *
   * Because both branches of this screen need it now. It used to live beside
   * the office-use panel, several hundred lines below the `for_inspection`
   * return, which was fine while the category was optional. It is not fine
   * once approveAndIssue() refuses an uncategorised filing: a filing whose
   * reviews are all in gets the compact inspection box and nothing else, so if
   * the picker only existed on the full sheet, an uncategorised filing in that
   * state would have no control anywhere in the product and no way to ever
   * issue. `const` bindings are in the temporal dead zone above their
   * declaration, so "needed by both branches" means "declared above both".
   *
   * ── What is and is not editable, which is the older half of this ──────────
   *
   * The DEADLINES are statute. RA 11032 gives an office three working days for
   * a simple transaction, seven for a complex one, twenty for a highly
   * technical one, and no LGU may grant itself a fourth tier or a longer count.
   * That is why the options come off the payload (`ra.tiers`) rather than being
   * written down in this file: the browser cannot offer what the API did not,
   * and the API reads `Ra11032::TIERS`, which is the law.
   *
   * WHICH TIER a given filing belongs to is not statute — the statute requires
   * the LGU to publish that in its Citizen's Charter, and Malabon has not told
   * us theirs (open question A10). Every tier in the register was therefore
   * assigned by a rule this project invented, which is precisely why the
   * provenance line below is not decoration: an officer has to be able to see
   * they are overruling a guess rather than filling in a blank.
   */
  const ra = app.ra11032 ?? null
  const tierOptions = ra?.tiers ?? []
  /*
   * The server's word on whether this filing may be reclassified at all, not
   * a second opinion computed here. A decided filing is refused by
   * WorkflowService::classify (`ApplicationStatus::isTerminal`), and a screen
   * that disagreed with it would draw a control the API answers 422 to.
   * `tierOptions.length` covers the other case — a payload from before this
   * field existed, where there is nothing to choose between.
   */
  /*
   * ── The officer no longer picks the RA 11032 category ────────────────
   *
   * Client, 27 September 2026: *"It is either we remove the selection or
   * not."* Removed. Malabon publishes the classification in its Citizen's
   * Charter — new and renewal business permits are Simple — so there is one
   * right answer per transaction type and `Ra11032::tierFor()` now returns
   * it. A per-filing picker could only ever let two officers put different
   * statutory deadlines on identical applications.
   *
   * A constant rather than deleting the six blocks behind it. The classify
   * ENDPOINT is deliberately still there and still tested: if BPLO comes
   * back and says a later edition of the charter reclassifies something, or
   * that they want an override after all, this is one word. Ripping a
   * hundred lines of JSX out of a twelve-thousand-line file on my own
   * reading of a PDF is the less reversible choice.
   */
  const canSetTier = false
  const tierValue = tierInput ?? ra?.tier ?? ''

  /*
   * Saveable when the value CHANGED, or when nobody has claimed it yet.
   *
   * The second half is what keeps the approval gate from being a trap. The tier
   * arrives pre-filled with Ra11032::tierFor's guess, so an officer who reads
   * the filing and agrees with it has nothing to change — and with the old
   * `changed`-only rule the Save button stayed shut, the guess stayed
   * unclaimed, and Approve stayed refused. The only way out was to pick a tier
   * they believed was wrong, save, and pick the right one back.
   *
   * Agreeing is a decision, and this is where the officer records it. The
   * server takes the same view: WorkflowService::classify no longer treats an
   * unchanged tier as a no-op while complexity_set_by_user_id is null.
   */
  const tierUnclaimed = ra !== null && ra.source !== 'officer'
  const tierChanged = tierValue !== '' && (tierValue !== (ra?.tier ?? '') || tierUnclaimed)

  /**
   * The filing has no category, so it may not be approved — the client's rule,
   * mirrored from WorkflowService::requireProcessingCategory.
   *
   * `ra !== null` is doing real work and is not defensive noise. `ra11032` is
   * optional on the Application type precisely because a payload built before
   * that block existed does not carry it, and reading "no category" off a
   * payload that never mentions categories would shut Approve on every filing
   * with no control anywhere to reopen it. Absent means UNKNOWN, and unknown
   * defers to the server, which refuses for real. Present-and-null is the only
   * thing this screen is entitled to call missing.
   */
  /*
   * `source !== 'officer'`, not `tier === null`.
   *
   * A filing made through the product never has a null tier — submit() seeds a
   * guess — so keying on null meant this never shut and the server's refusal
   * was unreachable. What the rule is actually about is whether a person chose,
   * and `source` is the server's own word for that: null when the payload
   * predates the block, 'automatic' when Ra11032::tierFor guessed, 'officer'
   * when somebody put their name to it.
   */
  /*
   * Never missing now: the tier is read from the charter at submission and
   * nobody has to confirm it, so the amber banner and the disabled Approve
   * it drove are both gone. See `canSetTier` directly above.
   */
  const categoryMissing = false

  async function saveTier() {
    // Guarded here as well as on the button, because the button is shut with
    // `aria-disabled` and an aria-disabled control is still clickable.
    if (!tierChanged || tierSaving || !canSetTier) return
    setTierSaving(true)
    setTierNote(null)
    setActionError(null)
    try {
      const updated = await assignments.classify(assignmentId, tierValue)
      const days = updated.ra11032?.statutory_working_days
      /*
       * The note states the DEADLINE, not just the category, because the
       * deadline is the thing that actually moved. It is recomputed from the
       * filing date rather than from today — RA 11032's clock runs from when
       * the applicant filed, not from when an office got round to categorising
       * — so reclassifying can leave a filing immediately overdue, and an
       * officer must not learn that from the queue tomorrow.
       */
      setTierNote(
        updated.deadline_at
          ? `Category saved${days ? ` at ${days} working days` : ''}. The RA 11032 deadline is now ${formatDate(updated.deadline_at)}, counted from the date this was filed.`
          : 'Category saved.',
      )
      // Local choice dropped so the reloaded record is what the select shows.
      setTierInput(null)
      reload()
    } catch (err) {
      setActionError(toApiError(err).message)
    } finally {
      setTierSaving(false)
    }
  }

  /**
   * The picker itself, in one place because two screens draw it.
   *
   * A plain function rather than a component: it closes over the same state
   * both call sites already share, and a nested component declaration would be
   * remounted on every render, which is how a `<select>` loses focus mid-choice.
   */
  function tierPicker() {
    return (
      <div className="grid gap-4 sm:grid-cols-[minmax(0,22rem)_auto] sm:items-end">
        <div className="block">
          {/*
           * `htmlFor` rather than a <label> WRAPPING the select, which
           * is how every other field on the office panel is written.
           *
           * The difference is not cosmetic for a select. An implicit
           * label's accessible name is computed from its whole
           * subtree, and the subtree includes the control — so a
           * wrapping label makes this field announce itself as
           * "Application category Complex — 7 working days", the
           * label and the current value run together, changing every
           * time the officer moves the select. Explicit association
           * leaves the name as the question and the value as the
           * answer, which is what a screen reader expects to read
           * back. (Same trap as the Evaluator Remarks label further
           * up, where the explanatory sentence lands in the name.)
           */}
          <label htmlFor="ra11032-tier">
            <FieldLabel required>Application category</FieldLabel>
          </label>
          <select
            id="ra11032-tier"
            className={officeInput}
            aria-describedby="ra11032-note"
            value={tierValue}
            onChange={(e) => setTierInput(e.target.value)}
          >
            {/*
             * Offered only while the filing genuinely has no
             * category. Once one is set there is no way back to
             * "uncategorised" — un-setting it would delete the
             * filing's deadline, and a filing with no RA 11032
             * clock is invisible to the compliance panel and, since
             * the client's rule, unapprovable.
             */}
            {!ra?.tier && <option value="">Not yet categorised</option>}
            {tierOptions.map((tier) => (
              <option key={tier.value} value={tier.value}>
                {tier.label} — {tier.statutory_working_days} working days
              </option>
            ))}
          </select>
        </div>
        <span className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={saveTier}
            aria-disabled={!tierChanged || tierSaving}
            aria-describedby={tierChanged ? undefined : 'ra11032-save-why'}
            className={`rounded-md px-3 py-2 text-xs font-semibold text-white ${
              tierChanged && !tierSaving ? 'bg-royal hover:bg-royal-hover' : 'bg-royal/50'
            }`}
          >
            {tierSaving ? 'Saving…' : 'Save category'}
          </button>
          {/*
           * It says why instead of vanishing. Same rule as the
           * renewal modal's Confirm and the inspection decision
           * buttons: a shut control that explains itself is the
           * only kind a keyboard user can make sense of.
           */}
          {!tierChanged && !tierSaving && (
            <span id="ra11032-save-why" className="text-xs text-ink-muted">
              {ra?.tier
                ? 'Pick a different category to save a change.'
                : 'Pick a category to save.'}
            </span>
          )}
        </span>
      </div>
    )
  }

  /*
   * ── May THIS office book the first visit on its own clearance? ────────────
   *
   * The step that had no screen. `approveClearance` moves a permit to
   * `for_inspection` and books nothing — the automatic scheduler was removed on
   * purpose, because "an automatic date is a promise made to the applicant by a
   * scheduler that does not know whether anyone is free" — so the office picks
   * the date in a second, separate act. Until this, no client called
   * `POST /applications/{id}/permits/{code}/inspection`, and a permit that
   * reached `for_inspection` stayed there: no visit, so nothing to pass, so the
   * filing never reached For Final Approval.
   *
   * ── The office boundary, taken from the payload rather than guessed ────────
   *
   * `data.clearance` is `AssignmentResource::clearanceRow()` — the permit this
   * office issues on this filing, matched on
   * `issuing_department_id === assignment.department_id`. That is the SAME
   * column `InspectionController::schedule` checks the caller against before it
   * answers 403, so the control is drawn exactly where the request will be
   * accepted and nowhere else. Null when this office issues no permit here, so
   * an office reading the filing without owning a clearance gets no control.
   *
   * The three other candidates were all worse. `app.permit_types` is the
   * filing's list, shared by every office — driving off it is how a sanitary
   * officer was once handed OBO's date inputs over a live Save (SEP-3). Office
   * forms carry a `department_code`, but only for a permit the applicant APPLIED
   * for; hand in a copy you already hold and there is no sheet, while the permit
   * still needs its inspection. And a permit-type lookup by code would be this
   * rule written down a second time, in the browser, where it can drift.
   *
   * ── The other three conditions ────────────────────────────────────────────
   *
   *  - `requires_inspection`, or there is no visit to book: a desk-only permit
   *    is granted by `approveClearance` itself and never sits here. BPLO's
   *    Business Permit is the one in the register today.
   *  - `status === 'for_inspection'` — the pivot state
   *    `scheduleClearanceInspection` demands, and the only one it accepts.
   *  - this office has NO visit on the filing yet. Not "no OPEN visit": after a
   *    failure the permit STAYS at `for_inspection` (recordInspection keeps the
   *    failed row), and the way on from there is Schedule re-inspection on the
   *    failed card, which the panel already draws. Two controls booking the same
   *    office's next visit, one of them silently discarding the failure from
   *    view, is the confusion `reinspect` was separated from `reschedule` to
   *    avoid.
   *
   * A courtesy, not the control: the API is still what decides, and a mismatch
   * surfaces as the panel's error line rather than as an unauthorised write.
   */
  const myClearance = data.clearance
  const myVisits = (app.inspections ?? []).filter(
    (visit) => visit.department?.code === data.department.code,
  )
  const bookFirstInspection =
    myClearance &&
    myClearance.requires_inspection &&
    myClearance.status === 'for_inspection' &&
    myVisits.length === 0
      ? {
          applicationId: app.id,
          code: myClearance.code,
          permit: myClearance.name,
        }
      : undefined

  /*
   * ── The "nothing left for this office" screen ─────────────────────────────
   *
   * A filing still being worked gets its own, much smaller page, and returns
   * before any of the review sheet below is built — but only for an office that
   * has nothing left to do on it.
   *
   * ── The premise this rested on, and why it is gone (INS-1) ────────────────
   *
   * This branch used to read `app.status === 'for_inspection'` and nothing
   * else, on the strength of a docblock asserting that a filing only REACHES
   * `for_inspection` because every review assignment completed, so `decided`
   * was always true by the time control got here. Commit 5da4daa made that
   * false: WorkflowService::afterReviewProgress now books the approving
   * office's visit and flips the filing to `for_inspection` on the FIRST
   * office's approval, leaving every other office's assignment `pending`.
   *
   * What followed was a deadlock, not a cosmetic slip. An office whose own
   * review was still pending landed on this page — a panel of somebody else's
   * visits, which `canAct` correctly refuses it — and so had no Approve and no
   * Return anywhere in the product. No approval means scheduleInspectionFor
   * never fires for that office, which means isFullyCleared never passes, which
   * means the seven permits are never issued. BIZ-2026-00958 sat with five
   * offices in exactly that state. The API never carried the block —
   * AssignmentController::approve has no status guard at all — which is why
   * every backend test passed straight over it.
   *
   * ── The rule now ──────────────────────────────────────────────────────────
   *
   * The review form appears if and only if THIS OFFICE still owes a review on
   * this filing. Both states live on one filing at the same time, and that is
   * the point rather than an edge case: on BIZ-2026-00958, BFP (completed) gets
   * the compact box and CHO (pending) gets its review form, on the same
   * `for_inspection` filing, in the same minute.
   *
   * That is also what keeps the client's two rejections honoured rather than
   * reverted — "why is the entire application form showing it should just be
   * like the other ones where its just a box", and, on a first pass that merely
   * folded the form behind a disclosure, "I can still see the application
   * details. Please remove this." Both were said from an office that HAD
   * finished its review, and that is precisely the seat that still gets the box
   * and nothing else. The form is not coming back for them; it is being
   * returned to the offices that were never allowed to do the work.
   *
   * The layout is updated-gui/82.png: page title, the business so the officer
   * can confirm they opened the right row, a centred serif "Application Status"
   * and the card. Messages stays because the mock's chat bubble has to mean
   * something — it is how an officer asks the owner about a finding, and
   * deleting the sheet must not delete that too.
   *
   * ── What would make this wrong later ──────────────────────────────────────
   *
   * Keying on `app.status` alone again, in either direction. And QueuePage's
   * tab partition must stay this same predicate: if the queue decides "this
   * office still owes a review" one way and this line decides it another, an
   * officer clicks a row under For Approval and lands on a screen with no
   * controls — which is the bug that was reported, restated.
   *
   * The `app.status` half of the test is read off the status rather than off
   * the presence of inspections: a visit can exist on a filing that has already
   * moved past inspection (a failed one stays on the record for good), and a
   * filing can sit at this stage before anything is scheduled.
   *
   * Every other status falls straight through to the sheet, unchanged.
   *
   * ── Re-keyed for the September flow (8 September 2026) ────────────────────
   *
   * This tested `app.status === 'for_inspection'`, and that status no longer
   * exists on an application — inspection belongs to one permit now. The branch
   * had therefore stopped firing altogether, silently: every office that had
   * finished its review was handed the whole application form back, which is
   * the exact thing the client twice asked to have removed.
   *
   * The stage it was describing is now an undecided `approved`, and the shape
   * is unchanged underneath. `approveClearance` completes an office's
   * assignment at the moment it accepts the paperwork and leaves the permit at
   * `for_inspection`, so an office in the old "reviewed, now waiting on the
   * visit" seat reads exactly as it always did: `!owesReview`, on a filing that
   * has not finished.
   *
   * `for_final_approval` is included, because five offices sitting finished
   * while BPLO signs off are in the same position — with ONE exception, and it
   * is load-bearing. BPLO's own assignment was completed by `approveMainForm`
   * at the very start, so `owesReview` is false for BPLO here too, and BPLO's
   * Approve at this status is what calls `approveOverall()` and mints the
   * Mayor's Permit. Hand BPLO the compact box and that button is nowhere in the
   * product — the INS-1 deadlock above, rebuilt at the other end of the
   * process. The exception is keyed on the ASSIGNMENT's department, not on the
   * reader's permissions, because that is what `approveAssignment` itself
   * branches on.
   *
   * ── The exception is now BPLO at EVERY stage, not only the last (#99) ─────
   *
   * "The whole initial-approval form should stay visible to BPLO; hide it only
   * from the other five offices." That sentence is this branch, read as an
   * asymmetry: the five are the ones the box was built for — they asked for it
   * twice, "why is the entire application form showing it should just be like
   * the other ones where its just a box" and then "I can still see the
   * application details. Please remove this" — and BPLO is the one seat that
   * never asked, because coordinating is reading.
   *
   * It was keyed on `for_final_approval` alone, which left BPLO a hole exactly
   * one stage wide. `approveMainForm` completes BPLO's assignment at initial
   * approval, so from the moment BPLO approves until the last clearance lands,
   * the filing sits at an undecided `approved` with `owesReview` false — and
   * BPLO, the office that signed the form and is fielding the applicant's
   * questions about it, could not open the form it had signed. That is
   * checklist item 8 as the office admin experiences it, "the application
   * disappears from the admin's view", and it is the half of #99 that was
   * missing rather than the half that was working.
   *
   * Nothing is handed back except the READING. `decided` is still true for BPLO
   * while the filing gathers, so the sheet opens in view mode with its
   * decision already recorded and no Approve — the controls are settled by
   * `decided` and `canAct`, which have not moved, and the API is unchanged
   * either way.
   */
  const bploCoordinatesThroughout = data.department.code === 'BPLO'

  /*
   * ── This office's own permit is accepted but not yet granted ────────────
   *
   * The third way in, and the one a clearance-only renewal needed. Client,
   * 4 October 2026, on a Sanitary renewal sitting at its site visit: *"This
   * should NOT BE APPROVED. IT IS STILL FOR INSPECTION"* — and then the
   * remedy, which is the right one: *"why not just make it similar to the
   * New Permit filing view where the admin can Approve or Reject, and even
   * Set Schedule For Inspection."*
   *
   * The two filings were reaching different screens from the same situation,
   * and the reason was that the test above asks the FILING's status. A new
   * filing is `approved` and gathering by the time its office accepts the
   * paperwork, so it took this branch and got the inspection panel — the only
   * place in the product that draws Set Schedule for Inspection. A renewal
   * carrying one clearance never leaves `for_approval`: its office's work IS
   * the filing, so there is no gathering stage for it to be in. It fell
   * through to the full review sheet, which has no inspection panel at all
   * and stamps a green "Approved" the moment the assignment closes — over a
   * progress rail reading For Inspection, two inches below.
   *
   * So the question is asked of the PERMIT instead, which is what both cases
   * actually have in common: this office has accepted the paperwork
   * (`!owesReview`) and its permit has not been granted or refused yet.
   * `data.clearance` is the office's own permit on this filing, matched
   * server-side on `issuing_department_id` — see the note on
   * `bookFirstInspection` for why nothing else here may be used for it.
   */
  const myPermitInFlight =
    data.clearance !== null &&
    data.clearance.status !== null &&
    !['approved', 'rejected'].includes(data.clearance.status)

  /*
   * ── The status, as a chip and one line (client, 19 October 2026) ────────
   *
   * *"remove that (the one with the Status -> Status -> Status thingy) and
   * replace it with something that does not consume too much space, like
   * just the status itself."* The progress rail (`ApplicationProgress`) is
   * gone from this page in every seat; what replaces it is the READER's
   * status — BPLO reads the filing's, a clearance office its own permit's
   * (the same split the rail made with `ownPermit`), so an office never sees
   * a filing stage that is not theirs — plus one muted line of context.
   *
   * The labels and tones are the shared ones (`filingStatusMeta`,
   * `clearanceStatusMeta`); nothing here names a status of its own. The line
   * is read off dates the payload already carries. The RA 11032 clause states
   * the deadline date and the statutory day count rather than a "day 3 of 7"
   * count: working days need Malabon's holiday calendar, which is the API's
   * (`ManilaCalendar`), and a browser guess would be wrong around every
   * holiday.
   */
  const ownClearanceStatus = foldsFiledSheet ? (data.clearance?.status ?? null) : null
  const statusMeta = ownClearanceStatus
    ? clearanceStatusMeta(ownClearanceStatus)
    : filingStatusMeta(app)
  const StatusIcon = TONE_ICONS[statusMeta.tone]
  const lastMoveInto = (to: string): string | null =>
    [...(app.status_history ?? [])].filter((h) => h.to_status === to && h.created_at).pop()
      ?.created_at ?? null
  const onDate = (words: string, iso: string | null | undefined) =>
    iso ? `${words} ${formatDate(iso)}` : words
  /*
   * A filing waiting on a decision says nothing beside its status: the "Decide
   * by … (RA 11032)" line went on 20 October 2026 with the Due column on
   * Manage Applications. Client: "No need to put Due. Remove it please. Also
   * remove it in the application form itself. Do for all offices that have
   * this."
   */
  const statusNote: string | null = (() => {
    if (ownClearanceStatus !== null) {
      switch (ownClearanceStatus) {
        case 'returned':
          return `${onDate('Returned', data.clearance?.returned_at)} — waiting for the owner`
        case 'rejected':
          return onDate('Rejected', data.clearance?.rejected_at)
        case 'for_inspection': {
          const next = myVisits
            .filter((v) => v.result === null && v.scheduled_at)
            .sort((a, b) => Date.parse(a.scheduled_at ?? '') - Date.parse(b.scheduled_at ?? ''))[0]
          return next ? onDate('Inspection on', next.scheduled_at) : 'Inspection not booked yet'
        }
        case 'approved':
          return onDate(
            'Approved',
            app.permit_types.find((p) => p.code === data.clearance?.code)?.decided_at,
          )
        default:
          return null
      }
    }
    if (app.status === 'returned') return `${onDate('Returned', lastMoveInto('returned'))} — waiting for the owner`
    if (app.status === 'rejected') return onDate('Rejected', lastMoveInto('rejected'))
    if (app.status === 'cancelled') return onDate('Cancelled by the owner', lastMoveInto('cancelled'))
    if (isGatheringOtherPermits(app)) return onDate('Paid', lastMoveInto('approved'))
    if (app.status === 'pending_payment') return `${onDate('Approved', lastMoveInto('pending_payment'))} — waiting for payment`
    if (app.status === 'approved') return onDate('Completed', lastMoveInto('approved'))
    return null
  })()
  const statusChip = (
    <span
      data-testid="review-status"
      className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
    >
      <span
        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${TONE_CLASSES[statusMeta.tone]}`}
      >
        <StatusIcon size={12} aria-hidden="true" />
        {statusMeta.label}
      </span>
      {statusNote && <span className="text-xs text-ink-muted">{statusNote}</span>}
    </span>
  )

  const nothingLeftForThisOffice =
    (isGatheringOtherPermits(app) || app.status === 'for_final_approval' || myPermitInFlight) &&
    !owesReview &&
    !bploCoordinatesThroughout

  if (nothingLeftForThisOffice) {
    return (
      <div>
        {backLink}
        {/*
          Named, because this screen is not only the Business Permit's any
          more. It reads "Business Permit" on BPLO's seat and whenever the
          office's own permit cannot be named, and the permit's own name
          everywhere else — a Sanitary officer sent here by a clearance-only
          renewal was being shown a heading about a permit their office does
          not issue.
        */}
        <PageTitle>{data.clearance?.name ?? 'Business Permit'}</PageTitle>

        <div className="mx-auto max-w-3xl">
          <p
            className={`text-center text-xl font-bold ${businessRemoved ? 'italic text-ink-muted' : 'text-ink'}`}
          >
            {businessRemoved ? 'Business removed from the register' : business.name}
          </p>
          <p className="mt-1 text-center text-sm font-semibold uppercase tracking-wide text-ink-muted">
            {business.ban ?? app.tracking_id}
          </p>
          <p className="mt-2 flex justify-center text-center">{statusChip}</p>

          <h2 className="display-serif mb-6 mt-4 text-center text-3xl text-ink">
            Application Status
          </h2>

          {/*
           * ── The one control this box carries beyond the visits ────────────
           *
           * Drawn only when the filing has no processing category, which on a
           * filing this far along means it predates the category being set at
           * submission. It is here because the alternative is a dead filing:
           * approveAndIssue() refuses an uncategorised application, so the last
           * inspector's Pass cannot release the permits, and this office has
           * already completed its review — the full sheet, and with it the
           * usual picker in For Office Use Only, is gone from this screen by
           * design ("I can still see the application details. Please remove
           * this"). No category, no control, no way out.
           *
           * Saving it here does not merely record a tier. WorkflowService::
           * classify() re-tests whether the filing is complete, so on a filing
           * whose reviews are all in and whose visits have all passed, this is
           * the press that issues the permits — which is why the copy says so
           * rather than letting an approval arrive unannounced.
           *
           * It disappears for good once set, and never appears at all on a
           * filing created since the gate.
           */}
          {categoryMissing && canSetTier && (
            <div className="mb-6 rounded-lg border-l-4 border-s-orange bg-s-orange-tint px-4 py-4">
              <p className="text-[11px] font-bold uppercase tracking-wide text-amber-800">
                RA 11032 · Processing Category
              </p>
              <p id="ra11032-note" className="mt-1 max-w-prose text-xs text-ink-secondary">
                This filing has never been categorised, so it has no RA 11032 deadline and cannot be
                approved. Any reviewing office may set it. The three categories and their day counts
                are fixed by RA 11032; the deadline is counted from the date the application was
                filed, not from today. If every review and inspection on this filing is already
                complete, saving a category is what issues the permits.
              </p>
              <div className="mt-3">{tierPicker()}</div>
              {tierNote && <p className="mt-2 text-xs font-medium text-s-green">{tierNote}</p>}
              {/*
               * saveTier() writes failures to `actionError`, and this branch
               * renders none of the review sheet that normally displays it —
               * without this line a refused save is completely silent on the
               * only screen from which this filing can be rescued.
               */}
              {actionError && <p className="mt-2 text-xs font-medium text-s-red">{actionError}</p>}
            </div>
          )}

          {/*
           * `reload`, not a local patch of the card. Recording the last
           * outstanding visit as passed issues this office's permit, and once
           * the last required permit lands `refreshReadiness` moves the filing
           * on — at which point this whole branch stops applying and the
           * officer should be looking at the filing as it now is, not at a
           * stale card.
           */}
          {/*
           * `filingStatus` is not a formality. The panel needs the FILING's
           * status to decide whether a failed visit may be re-inspected — one
           * of the three conditions the API checks — and the copy of that
           * status nested inside each inspection on this payload does not carry
           * it (AssignmentController::show selects the stub without the
           * column). This screen has the real one, so it hands it over.
           */}
          <InspectionDecisionPanel
            inspections={app.inspections ?? []}
            filingStatus={app.status}
            applicationType={app.application_type}
            onChanged={reload}
            book={bookFirstInspection}
          />

          {/*
            The rail stood here ("but the progress thingy is cool") until the
            client asked for it to go on 19 October 2026 — the status chip
            under the business name above replaces it, in every seat.
          */}
        </div>
      </div>
    )
  }

  // Read back from the record, not typed here: the paper form still carries
  // these boxes, but the system already knows every one of them.
  const officeRecord = [
    { label: 'Date of Receipt', value: formatDate(app.submitted_at) },
    { label: 'Received by', value: data.officer?.name ?? '' },
    { label: 'Business Account No.', value: business.ban ?? '' },
    { label: 'PSIC Code', value: business.lines?.[0]?.psic_code?.code ?? '' },
  ]
  /*
   * The bill this filing carries. An amendment has no Tax Order of Payment —
   * its fixed fee waits for the January renewal — so it reads `amendment_fee`.
   */
  const assessedFee = app.fee_assessment?.total_amount ?? app.amendment_fee ?? null

  /*
   * One group per issuance-date-bearing sheet THIS READER ACTUALLY HOLDS.
   *
   * This used to read `app.permit_types` — the filing's permit types, which
   * every office on the filing shares — so a sanitary officer opening a filing
   * that happens to carry an occupancy permit was shown OBO's "Building Permit
   * Date Issued" and "FSEC Date Issued" inputs with a live Save dates button
   * (SEP-3). They could type a real date and press it, and the API answered
   * "This application is not yours." The filing WAS theirs; the sheet was not.
   * A dead end rather than an auth hole — the server holds — but a dead end
   * whose error message pointed at the wrong thing.
   *
   * Driving the panel off the office forms that ARRIVED puts it exactly where
   * the Save will be accepted, because the two are the same rule read from two
   * ends: `readableCode` decides both which sheets are serialised onto this
   * payload and whether the PUT is allowed.
   *
   * Since issue #95 that list is the reader's OWN sheets, which costs one thing
   * and it is named here rather than discovered: BPLO no longer gets this panel
   * on OCCUPANCY, so it cannot type "Building Permit Date Issued" on OBO's
   * behalf. The server would still take the write — `view_any_office` has not
   * moved — so this is the screen declining to offer one office another
   * office's paperwork, not a refusal. OBO gets the panel on its own sheet,
   * which is whose date it is. Put it back by restoring the sheet, above.
   *
   * It also fixes SEP-3's other half in passing. Once the payload is filtered,
   * a foreign office reading `app.permit_types` would have found no saved sheet
   * to prefill from and been handed EMPTY date inputs over a live Save — worse
   * than before. There is now no group to render for them at all.
   *
   * `permit_type_name` is the sheet's own name; `app.permit_types` is consulted
   * only as a fallback, and only ever for a code this reader already holds.
   */
  const issuedGroups = officeForms
    .filter((form) => OFFICER_DATE_FIELDS[form.permit_type_code])
    .map((form) => {
      const saved = form.form_data ?? {}
      const code = form.permit_type_code
      return {
        code,
        name:
          form.permit_type_name ?? app.permit_types.find((pt) => pt.code === code)?.name ?? code,
        fields: OFFICER_DATE_FIELDS[code].map((field) => {
          const stored = saved[field.key]
          return {
            ...field,
            value: issued[`${code}.${field.key}`] ?? (typeof stored === 'string' ? stored : ''),
          }
        }),
      }
    })

  async function saveIssuedDates(group: (typeof issuedGroups)[number]) {
    setIssuedSavingCode(group.code)
    setIssuedNote(null)
    setActionError(null)
    try {
      const payload = Object.fromEntries(group.fields.map((f) => [f.key, f.value || null]))
      await officeFormsApi.save(app.id, group.code, payload)
      setIssuedNote(`${group.name} office entries saved.`)
      reload()
    } catch (err) {
      setActionError(toApiError(err).message)
    } finally {
      setIssuedSavingCode(null)
    }
  }

  async function approve() {
    /*
     * The same refusal the API makes, made before the request rather than
     * after it. Guarded here as well as on the button because Approve is shut
     * with `aria-disabled`, and an aria-disabled control is still clickable —
     * the whole reason it is written that way is that a control removed from
     * the tab order takes the sentence explaining itself with it.
     *
     * Not an early `return` into silence: an officer who got here has already
     * pressed the button, so say why. `#for-office-use` is where the fix is
     * and the banner above the sheet links to it.
     */
    if (categoryMissing) {
      setActionError(
        'Choose this application’s processing category under For Office Use Only before approving it.',
      )

      return
    }
    // Approve is shut while the amendment waits for its clearance.
    if (amendmentWait.length > 0) return
    // The API's own one-line refusal, said before the request.
    if (ticksOtherPermits && otherPermitIds.length === 0) {
      setActionError('Tick the other permits this business needs.')

      return
    }
    setBusy(true)
    setActionError(null)
    try {
      await assignments.approve(
        assignmentId,
        remarks.trim() || undefined,
        ticksOtherPermits ? otherPermitIds : undefined,
      )
      /*
       * Raised before the reload, and deliberately not by this component: the
       * reload is what changes this screen out from under the officer, and the
       * confirmation has to outlive that. It is owned by ReviewPage, one level
       * up, so no early return below can take it down. See the note there.
       */
      onApproved()
      reload()
    } catch (err) {
      setActionError(toApiError(err).message)
    } finally {
      setBusy(false)
    }
  }

  /**
   * The text behind Reject AND Return — one function, two endpoints.
   *
   * `popup` is the only thing that decides which: 'reject' ends the whole
   * application (BPLO and admin only, `application.reject`), 'return' sends
   * this office's assignment back for revision. Read that before changing
   * either; a mistake here fires the strongest action in the system down the
   * path meant for the recoverable one.
   *
   * `text` is the composer's textarea, which is now SEEDED from the Evaluator
   * Remarks box rather than starting blank (SEP-6). It is still the composer's
   * text that is sent, not the box's — the officer sees it, can edit it, and
   * confirms it — so nothing is dispatched that was not on screen at the moment
   * the button was pressed.
   */
  async function sendRemark(
    text: string,
    target: string | null = null,
    remedy = '',
    /** One remark per ticked field, keyed by its `form:` code. */
    notes: Record<string, string> = {},
  ) {
    /*
     * The composer disables Confirm on an empty box, but the guard is here as
     * well as there: both endpoints require the text, and a rejection or return
     * with no reason leaves the applicant a decision they cannot act on.
     */
    if (!text.trim()) {
      setActionError('Write the reason before sending this decision.')
      return
    }
    setBusy(true)
    setActionError(null)
    try {
      /*
       * The pointer goes only with a RETURN. Rejecting is the whole filing —
       * `applications.reject` has no permit to hang a target on, and the
       * composer does not offer the control there either.
       */
      if (popup === 'reject') await applications.reject(app.id, text)
      /*
       * The office's own refusal, and the middle of the three in severity:
       * it does not end the filing, and it does suspend the business permit
       * the applicant is already holding. No `target` — see the client.
       */
      /*
       * Refusing names its rows too, since 30 September 2026. The applicant
       * reads a refusal in the same dialog they read a return in, so the
       * more serious decision stops being the vaguer one.
       */
      else if (popup === 'reject_permit')
        await assignments.reject(assignmentId, text, remedy, target, notes)
      /*
       * Amending is the same composer against a different endpoint. The
       * filing is already with the applicant, so this replaces what was
       * asked for instead of sending it back a second time — which is not
       * legal and should not be, since a repair may be under way.
       */
      else if (popup === 'amend')
        await assignments.amendReturn(assignmentId, text, target, notes)
      else await assignments.return(assignmentId, text, target, notes)
      setPopup(null)
      reload()
    } catch (err) {
      setActionError(toApiError(err).message)
    } finally {
      setBusy(false)
    }
  }

  /*
   * Send the whole business, not a patch.
   *
   * The endpoint runs the APPLICANT's validator, which asks for the
   * required fields together — a name without an address is not a valid
   * business however few boxes the officer touched. So the current record
   * goes up with the edits laid over it.
   */
  /*
   * Send the WHOLE business, not a patch.
   *
   * The endpoint runs the applicant's own validator, which asks for the
   * required fields together — a name with no barangay is not a valid
   * business however few boxes the officer touched. So the record as it
   * stands goes up with the buffer laid over it.
   *
   * That cuts both ways and the second edge is the dangerous one: the
   * writer treats an ABSENT key as a cleared answer for most columns, so
   * anything omitted here is destroyed rather than left alone. The map pin
   * is the sharpest case — `syncAddressAndLines` defaults latitude and
   * longitude to null — and CPDD rules the locational clearance off it. So
   * the fields nobody edits are restated too, explicitly, below.
   */
  async function saveFields() {
    if (!fieldEditsValid || !fieldEditsDirty || fieldReason.trim() === '') return
    setSavingFields(true)
    setFieldSaveError(null)
    try {
      /** The buffer if the officer touched it, else the record. */
      const at = (key: string, current: string | number | null | undefined): string =>
        fieldEdits[key] ?? (current == null ? '' : String(current))
      /** A blank box is a cleared answer, and the column is nullable. */
      const blank = (value: string): string | null =>
        value.trim() === '' ? null : value.trim()
      /** Yes/No chips hold '1' and '0'; the column holds a boolean. */
      const flag = (key: string, current: boolean | null | undefined): boolean =>
        key in fieldEdits ? fieldEdits[key] === '1' : current === true

      const addr = business.address
      const organization = at('economic_organization', business.economic_organization)

      await applications.updateFields(app.id, {
        name: at('name', business.name),
        trade_name: blank(at('trade_name', business.trade_name)),
        registration_type: blank(at('registration_type', business.registration_type)),
        registration_number: blank(at('registration_number', business.registration_number)),
        tin: blank(at('tin', business.tin)),
        president_officer_name: blank(
          at('president_officer_name', business.president_officer_name),
        ),
        citizenship: blank(at('citizenship', business.citizenship)),
        capital_participation_filipino: blank(
          at('capital_participation_filipino', business.capital_participation_filipino),
        ),
        economic_organization: blank(organization),
        /* Only meaningful under "Others"; cleared with the choice. */
        economic_organization_others:
          organization === 'others'
            ? blank(
                at('economic_organization_others', business.economic_organization_others),
              )
            : null,
        capital_investment: blank(at('capital_investment', business.capital_investment)),
        has_tax_incentives: flag('has_tax_incentives', business.has_tax_incentives),
        is_rented: flag('is_rented', business.is_rented),
        emergency_contact_name: blank(
          at('emergency_contact_name', business.emergency_contact_name),
        ),
        emergency_contact_number: blank(
          at('emergency_contact_number', business.emergency_contact_number),
        ),
        /*
         * Restated, not edited. The wizard stopped asking for the lessor
         * on 16 September 2026 and the zoning sheet still collects it, so
         * omitting these would blank an answer another office wrote.
         */
        lessor_name: business.lessor_name ?? null,
        lessor_address: business.lessor_address ?? null,
        lessor_contact: business.lessor_contact ?? null,
        monthly_rental: business.monthly_rental ?? null,
        owner: {
          surname: blank(at('owner.surname', business.owner?.surname)),
          given_name: blank(at('owner.given_name', business.owner?.given_name)),
          middle_name: blank(at('owner.middle_name', business.owner?.middle_name)),
          suffix: blank(at('owner.suffix', business.owner?.suffix)),
          gender: blank(at('owner.gender', business.owner?.gender)),
        },
        address: {
          house_bldg_no: blank(at('address.house_bldg_no', addr?.house_bldg_no)),
          /*
           * `street` is `sometimes|required`, so a filing made before the
           * House/Street split — which carries the whole address in
           * `line1` and nothing in `street` — must not send the key at
           * all, or the validator refuses a filing for a box the officer
           * never saw. When it is sent, `line1` is recomposed from it.
           */
          ...(blank(at('address.street', addr?.street)) === null
            ? { line1: addr?.line1 ?? null }
            : { street: at('address.street', addr?.street).trim() }),
          line2: blank(at('address.line2', addr?.line2)),
          block: blank(at('address.block', addr?.block)),
          lot: blank(at('address.lot', addr?.lot)),
          lot_area_sqm: blank(at('address.lot_area_sqm', addr?.lot_area_sqm)),
          barangay_id: Number(at('address.barangay_id', addr?.barangay?.id)) || null,
          telephone: blank(at('address.telephone', addr?.telephone)),
          mobile_number: blank(at('address.mobile_number', addr?.mobile_number)),
          email: blank(at('address.email', addr?.email)),
          website: blank(at('address.website', addr?.website)),
          postal_code: addr?.postal_code ?? null,
          /* The pin CPDD rules the clearance from. Dropping it wipes it. */
          latitude: addr?.latitude ?? null,
          longitude: addr?.longitude ?? null,
        },
        /*
         * Restated unchanged. The lines are a table with its own editor on
         * the applicant's side, and the writer REPLACES them wholesale —
         * so they have to go up even though no box here touches them.
         */
        lines: (business.lines ?? []).map((l) => ({
          psic_code_id: l.psic_code?.id ?? null,
          capitalization: l.capitalization,
          line_of_business: l.line_of_business ?? null,
          products_services: l.products_services ?? null,
        })),
        /*
         * Group 2's reason (OfficerEditRules): audited with the old and new
         * values and sent to the owner in "BPLO corrected your …".
         */
        reason: fieldReason.trim(),
      })

      setFieldEdits({})
      setFieldReason('')
      setConfirmFieldSave(false)
      reload()
    } catch (err) {
      setFieldSaveError(toApiError(err).message)
    } finally {
      setSavingFields(false)
    }
  }

  async function assignOfficer() {
    if (!assignTarget) return
    setAssignBusy(true)
    setAssignNote(null)
    setActionError(null)
    try {
      const assigned = await assignments.assign(
        assignmentId,
        Number(assignTarget),
        assignReason.trim() || undefined,
      )
      setAssignNote(`Assigned to ${assigned.officer?.name ?? 'the selected officer'}.`)
      setAssignReason('')
      reload()
    } catch (err) {
      setActionError(toApiError(err).message)
    } finally {
      setAssignBusy(false)
    }
  }

  // Officers in this assignment's department (assign target options).
  const deptOfficers = (allUsers ?? []).filter(
    (u) =>
      !u.roles.includes('business_owner') &&
      u.is_active &&
      u.department?.code === data.department.code,
  )

  /*
   * The banner's list of what Edit mode turns on ("Edit mode. Your office
   * fills in N fields.") was built here from the controls' own gates (SEP-5).
   * It went on 6 October 2026 with the View-mode paragraph (Ken: no
   * descriptions on Manage Applications); the fields are on the page under
   * For Office Use Only, and the Edit pill says which mode is on.
   */

  /*
   * Why the rest is locked, and what to do about it — the two sentences the
   * banner was missing.
   *
   * The reason is not arbitrary and is worth stating: the sheet is the
   * applicant's sworn declaration. They signed it (rendered further down) and
   * consented to it under RA 10173, and the API enforces the same split —
   * OfficeFormController lets the owner write the answers and the reviewing
   * officer write only the issuance dates, with `array_diff_key` /
   * `array_intersect_key` making it impossible for either to reach the other's
   * keys. The remedy is Return: the applicant fixes their own answer.
   */
  /*
   * Nine words, because that is all the officer has to DO something with:
   * they cannot edit, and Return is the way. The reasoning — RA 10173, the
   * signature on the sheet, the API-level split — is in the comment above
   * this, where somebody questioning the lock will look for it, rather
   * than on screen above every filing.
   */
  /*
   * Rewritten 5 October 2026. "The applicant's answers are locked" stopped
   * being true on 1 October, when Edit mode began correcting the filing's
   * own answers (a968ca5), and on 4 October the office's own sheet joined
   * them. A tester typed into Street under that banner, saw no Save near the
   * box, and reloaded to find it gone. Neither path autosaves — the client's
   * instruction — so what the officer needs to know is where the Save is.
   */
  const lockedNote = 'Changed answers are kept only when you press Save.'

  /*
   * The one genuinely good sentence in the old copy, kept: an office's own
   * refusal is not the same act as ending the filing for everybody. Six of the
   * eight staff roles cannot reject at all, and they should learn that here
   * rather than by hunting for a button that was never drawn for them.
   */
  /*
   * Three sentences were two until 24 September 2026, when an office gained
   * a refusal of its own. The old line told a clearance office that
   * "returning is how your office refuses this filing", which is now the
   * wrong advice for the case that matters — a return asks for a fix, and an
   * office that cannot grant the permit at all needs the other button.
   *
   * What each costs is stated, because that is the whole basis for choosing
   * between them and an officer should not have to learn it by pressing one.
   */
  /*
   * ── A refusal is only available after the visit ─────────────────────────
   *
   * `ClearanceStatus::allowedNext` permits Rejected from ForInspection and
   * nowhere else, and `rejectClearance` refuses it again with a message. This
   * is the third and friendliest guard: the button is simply not drawn where
   * pressing it could not work.
   *
   * It is also what answers the client's question about Reject and Return
   * looking alike. They are never on screen at the same time now — Return
   * belongs to the stage where an officer is reading paperwork, Reject to the
   * stage after somebody has been to look — so there is no moment where an
   * officer picks between two similar red buttons.
   */
  /**
   * Is this sitting with the APPLICANT rather than with an office?
   *
   * A return hands the work back. Until they resubmit there is nothing for
   * any office to decide, and every decision control is withheld — see the
   * note at the head of this patch for the three that were not.
   *
   * BPLO reads the FILING's status and a clearance office reads its own
   * CLEARANCE's, because that is the object each seat decides about: an
   * office whose clearance went back is waiting even while the filing
   * itself carries on.
   */
  /**
   * Days a returned filing has sat since the office handed it back.
   *
   * Read from the status history rather than `updated_at`, which moves
   * whenever anything touches the row — an analytics refresh would reset the
   * clock and the filing would never look abandoned. The last transition INTO
   * `returned` is the moment the applicant was handed the work, which is the
   * only date this question is about.
   *
   * Null when the filing is not returned, or when the history does not carry
   * it. Null withholds Reject, which is the safe direction: the cost of
   * withholding is queue clutter, the cost of offering it wrongly is someone's
   * application.
   */
  const daysSinceReturned = (() => {
    if (app.status !== 'returned') return null

    const last = [...(app.status_history ?? [])]
      .filter((h) => h.to_status === 'returned' && h.created_at)
      .pop()
    if (!last?.created_at) return null

    return (Date.now() - Date.parse(last.created_at)) / 86_400_000
  })()

  /**
   * Untouched long enough to treat as abandoned.
   *
   * Thirty days, and deliberately NOT the RA 11032 deadline — that clock
   * measures the office and is three working days under Malabon's charter.
   * Borrowing it would tie the applicant's patience to a figure that exists to
   * limit the city's.
   *
   * A wait rather than an automatic close, because of who pays when the rule
   * is wrong: a lingering filing costs the office some clutter it can see, an
   * auto-close costs the applicant their application and they may not find out
   * until they are at the counter.
   */
  const RETURN_ABANDONED_DAYS = 30
  const returnAbandoned =
    daysSinceReturned !== null && daysSinceReturned >= RETURN_ABANDONED_DAYS

  const withApplicant = canReject
    ? app.status === 'returned'
    : data.clearance?.status === 'returned'

  /**
   * May this seat end the whole filing?
   *
   * Not while BPLO is merely READING it (`for_approval`) — the client's
   * rule of 27 September — and not while it is with the applicant. The
   * first version of this said `status !== 'for_approval'` alone, which
   * excluded one status where it meant to describe a stage, and so put a
   * Reject button on a filing the applicant was still correcting.
   *
   * The API is deliberately unchanged. `rejectApplication` still accepts a
   * For Approval filing, because this is a rule about what BPLO is OFFERED
   * while reading, not a new invariant — and tightening that service without
   * cause broke a dozen legitimate callers once already.
   */
  const mayRejectFiling = canReject && !withApplicant && app.status !== 'for_approval'

  /**
   * ── Which other permits a NEW business needs, ticked by BPLO ─────────────
   *
   * Client, 5 October 2026: *"BPLO decides, no rules — but without
   * pre-ticked. Do not put reason too."* A new filing is submitted carrying
   * the Business Permit alone; at For Approval BPLO ticks the clearances it
   * needs and approves, and only those are billed and opened after payment
   * (`WorkflowService::approveMainForm`). Renewals carry what the applicant
   * picked and amendments what the move requires, so neither shows this.
   *
   * Labels are the client's wording, keyed by code in the order the client
   * listed them; ids come from the permit-types reference list.
   */
  const ticksOtherPermits =
    data.department.code === 'BPLO' &&
    app.status === 'for_approval' &&
    app.application_type === 'new'
  /*
   * ── An amendment waiting for its Zoning Clearance ──────────────────────
   *
   * Client, 10 November 2026, choosing "Waiting for Zoning instead of an
   * error": a move carries a Zoning Clearance, and `approveAmendment`
   * refused BPLO's Approve with a red bar until CPDO issued it. Approve is
   * shut beforehand now (aria-disabled, AGENTS.md §6.2) with an amber line
   * saying what it waits for. The server's refusal stays as the safety net;
   * BPLO is told when it clears (`tellBploAmendmentIsClear`).
   *
   * BPLO's seat only: CPDO opens the same amendment to approve its own
   * clearance, which this must never shut.
   */
  const amendmentWait =
    data.department.code === 'BPLO' && app.application_type === 'amendment'
      ? (app.amendment_waiting_for ?? [])
      : []
  const amendmentWaitLine = amendmentWait
    .map((w) => {
      const state =
        w.state === 'with_office'
          ? `with ${w.office ?? 'its office'}`
          : w.state === 'with_applicant'
            ? 'sent back to the applicant'
            : 'not handed in yet'

      return `Waiting for ${w.name}${w.office ? ` (${w.office})` : ''}: ${state}`
    })
    .join('. ')
  const otherPermitChoices = OTHER_PERMIT_CHOICES.flatMap(([code, label]) => {
    const type = (permitTypesRef.data ?? []).find((t) => t.code === code)

    return type ? [{ id: type.id, label }] : []
  })
  const tickedOtherPermits = otherPermitChoices.filter((c) => otherPermitIds.includes(c.id))
  /** After BPLO's approval: the set it chose, read off the filing. */
  const chosenOtherPermits =
    data.department.code === 'BPLO' &&
    app.application_type === 'new' &&
    !['draft', 'for_approval', 'returned'].includes(app.status)
      ? (app.permit_types ?? []).filter((pt) => pt.code !== 'BUSINESS').map((pt) => pt.name)
      : []

  const mayRefusePermit = !canReject && data.clearance?.status === 'for_inspection'
  /**
   * May this seat send the permit back?
   *
   * The reading stage, and only it. `ClearanceStatus::allowedNext` permits
   * Returned from ForApproval and nowhere else, so once a visit is booked
   * the office's two answers are approve or refuse — and drawing a third
   * that the service refuses is the fault this fixes.
   *
   * BPLO always may. Its Return sends back the whole form, or one uploaded
   * clearance at Final Approval; neither is a `ClearanceStatus` move.
   */
  const mayReturn = !withApplicant && (canReject || data.clearance?.status === 'for_approval')
  /*
   * May this office change what it already asked for?
   *
   * Only while the thing it returned is still returned — which is exactly
   * when Return itself is withheld. `amendReturn` refuses anything else
   * server-side, so this is the screen agreeing with the rule rather than
   * inventing one: offering a button that answers 422 is the shape this
   * page has been bitten by before.
   */
  /*
   * What this office last asked for, for the amend composer to open on.
   *
   * BPLO's pointer is on its assignment and its notes on the filing; an
   * office's are on its own permit row, because one filing carries six
   * permits and each office's question is about its own.
   */
  const openReturnTargets = (
    canReject ? (data.remarks_target ?? '') : (data.clearance?.return_target ?? '')
  )
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t !== '')
  /* The whole-filing sentence this office last wrote, for the same reason. */
  const openReturnRemark = canReject ? data.remarks : (data.clearance?.return_remark ?? null)
  const openReturnNotes = canReject
    ? (app.return_notes ?? {})
    : (data.clearance?.return_notes ?? {})

  const mayAmendReturn = canReject
    ? app.status === 'returned'
    /*
     * Returned OR refused. A refusal is the one that most needs correcting:
     * it suspends the Business Permit while it stands, so an officer who
     * ticked the wrong row is holding a trading business shut over a
     * mistake. `amendClearanceReturn` accepts both, so this agrees with it
     * rather than offering a button that answers 422.
     */
    : data.clearance?.status === 'returned' || data.clearance?.status === 'rejected'

  /**
   * The one thing this seat's buttons cannot say about themselves.
   *
   * Four seats, one short sentence each, and an empty string where the
   * controls already speak for themselves. Every branch used to carry two
   * or three sentences; what is kept from each is its CONSEQUENCE, because
   * that is the part an officer cannot read off a button.
   *
   * BPLO and the five offices share this page and do NOT share these
   * sentences — see `canReject` for the split.
   */
  const decisionNote = withApplicant
    ? /*
       * Two situations wearing one status. An empty button row needs a
       * reason or it reads as the page failing to load its controls — and a
       * row that has just grown a Reject button needs one more, because the
       * officer last saw this filing without it.
       */
      returnAbandoned
      ? `Returned ${Math.floor(daysSinceReturned ?? 0)} days ago and not resubmitted. `
        + 'Reject is available again so an abandoned filing can be closed.'
      : 'This filing is with the applicant until they resubmit, so there is nothing to decide yet.'
    : canReject
    ? // BPLO reading a filing: Reject is not drawn, and Return now explains
      // itself in the composer. Nothing left worth a banner.
      (mayRejectFiling ? 'Rejecting ends the filing for every office.' : '')
    : mayRefusePermit
      ? 'Rejecting this permit suspends their Business Permit until they apply again.'
      : 'A permit can only be refused after its inspection.'

  /*
   * What is left of the mode banner: a closed review's status, and in Edit
   * mode the two things a button cannot say about itself — that changed
   * answers wait for Save, and the consequence of this seat's decision. View
   * mode says nothing (6 October 2026, Ken); the old paragraph explained the
   * page's layout.
   */
  const modeNote = decided
    ? 'This review is closed. The page is a record of the application and the decision made on it.'
    : editing
      /*
       * Joined on a filter, so the one seat whose `decisionNote` is empty —
       * BPLO reading a filing — does not get a trailing space inside the
       * banner.
       */
      ? [lockedNote, decisionNote].filter(Boolean).join(' ')
      : ''

  /*
   * ── A summary of the filed sheet used to live here ──────────────────────
   *
   * The filed application sat behind a disclosure, and a collapsed region
   * labelled "Show more" is a mystery box — the officer who needs the
   * barangay, or the floor area, or the uploaded requirements has nothing
   * telling them THIS is where those live. So the control carried a sentence
   * built from the payload: "business registration and address, line of
   * business, 8 uploaded requirements, the fee declaration and the signed
   * data-privacy consent".
   *
   * Both are gone. The disclosure went on 16 September 2026 — BPLO's review IS
   * reading the application, so hiding it behind a press made the reviewer's
   * one job a step — and a sentence listing what is directly beneath it is
   * just a second heading.
   *
   * One rule it enforced is worth keeping in words, because it came out of a
   * reported leak: the summary named the other offices' answers ONLY when the
   * payload actually carried somebody else's sheet, so a sanitary officer was
   * never promised a section that would open empty. That rule now lives where
   * it belongs — the summary no longer names other offices' answers at all,
   * Section D having been removed outright (#95) — rather than in a caption
   * describing a rule the screen keeps somewhere else.
   */

  /*
   * What each named row was told, keyed by its code.
   *
   * Both sources, because this sheet shows both kinds of return: BPLO's
   * notes hang off the filing, an office's off its own permit row.
   */
  const remarkNotes: Record<string, string> = {
    ...(app.return_notes ?? {}),
    ...(data.clearance?.return_notes ?? {}),
  }

  /*
   * The composed sentence broken back into its parts.
   *
   * Read from the pointer rather than split on "; " — an officer writing
   * a semicolon inside a note is ordinary, and splitting would quietly
   * turn one remark into two. Returns nothing unless EVERY code resolves,
   * so a partial list never replaces a complete sentence.
   */
  const remarkItems = (target: string | null): { label: string; note: string }[] => {
    const codes = (target ?? '')
      .split(',')
      .map((c) => c.trim())
      .filter((c) => c !== '')
    if (codes.length === 0) return []

    const items = codes
      .filter((c) => (remarkNotes[c] ?? '').trim() !== '')
      .map((c) => ({
        label: returnTargets.find((t) => t.value === c)?.label ?? c,
        note: remarkNotes[c],
      }))

    return items.length === codes.length ? items : []
  }

  const existingRemarks = [
    ...app.assignments
      .filter((a) => a.remarks)
      .map((a) => ({
        key: `a-${a.id}`,
        author: a.officer?.name ?? a.department.name,
        remark: a.remarks as string,
        items: remarkItems(a.remarks_target ?? null),
      })),
    ...(app.rejection_reason
      ? [
          {
            key: 'rejection',
            author: officerName,
            remark: app.rejection_reason,
            /* A whole-filing refusal names no rows. */
            items: [],
          },
        ]
      : []),
  ]

  /*
   * ── Corrections by field, newest first ──────────────────────────────
   *
   * Feeds the CORRECTED badge and the "was …" line on every correctable
   * box in Sections A and B. Client, 29 September 2026: *"I just Returned
   * -> Resubmitted this specific field and it did not show the previous
   * record … Please be consistent and uniform with the other fields as
   * well."* The sheet already carried these facts at the top under
   * "Corrected after your return"; this puts them where the officer is
   * actually reading, which is what Section C had just been given.
   *
   * Reversed as it groups, because the API sends them oldest-first and
   * every reader here wants the most recent change at [0].
   */
  const correctionsByTarget = (app.corrections ?? []).reduce((byTarget, correction) => {
    const existing = byTarget.get(correction.target)
    if (existing) {
      existing.unshift(correction)
    } else {
      byTarget.set(correction.target, [correction])
    }

    return byTarget
  }, new Map<string, ApplicationCorrection[]>())

  /*
   * ── The jump bar (client, 19 October 2026) ──────────────────────────────
   *
   * "A slim section jump bar at the top (A, B, C… / office sheets) that
   * stays visible." One button per part of the sheet that is actually drawn
   * for this seat, in sheet order. A section inside a folded bar opens its
   * bar first — jumping to "B" and landing on a closed disclosure would be a
   * jump to nowhere.
   */
  const FILED_SECTIONS = ['review-amendment-from', 'review-location', 'review-a', 'review-b', 'review-c']
  const jumpItems: { id: string; label: string; title: string }[] = [
    ...ownOfficeForms.map((form) => ({
      id: `sheet-${form.permit_type_code}`,
      label: 'Your form',
      title: `Your office’s form — ${form.permit_type_name ?? form.permit_type_code}`,
    })),
    ...(bploReadsClearances && restsOn.length > 0
      ? [{ id: 'review-clearances', label: 'Clearances', title: 'The clearances this permit rests on' }]
      : []),
    ...(app.requested_changes !== null
      ? [{ id: 'review-changes', label: 'Changes', title: 'The changes this amendment asks for' }]
      : []),
    { id: 'review-location', label: 'Location', title: 'Location & Zoning' },
    { id: 'review-a', label: 'A · Business', title: 'Section A · Business Information & Registration' },
    { id: 'review-b', label: 'B · Operation', title: 'Section B · Business Operation' },
    { id: 'review-c', label: 'C · Documents', title: 'Section C · Documentary Requirements' },
    ...(editing ? [{ id: 'for-office-use', label: 'Office use', title: 'For Office Use Only' }] : []),
    ...(taxOrderBlock ? [{ id: 'review-tax', label: 'Tax order', title: 'Tax Order of Payment' }] : []),
  ]
  const jumpTo = (id: string) => {
    if (FILED_SECTIONS.includes(id) && foldsApplication && !sheetOpen) setSheetOpen(true)
    if (id === 'review-tax' && !taxOpen) setTaxOpen(true)
    // After the fold has rendered open, or the section has no box to land on.
    window.setTimeout(() => {
      const target = document.getElementById(id)
      if (!target) return
      const bar = document.querySelector('[data-review-sticky]')?.getBoundingClientRect().height ?? 0
      window.scrollTo({
        top: window.scrollY + target.getBoundingClientRect().top - bar - 8,
        behavior: 'smooth',
      })
    }, 30)
  }
  /*
   * The search's half of the folds: open a folded bar whose text holds the
   * query, so a match in the business permit application or the Tax Order
   * of Payment is found rather than reported missing. `textContent` reads a
   * `hidden` region perfectly well; only the painting needs it open.
   */
  const revealFor = (query: string): boolean => {
    const needle = query.toLowerCase()
    const holds = (id: string) =>
      (document.getElementById(id)?.textContent ?? '').toLowerCase().includes(needle)
    let opened = false
    if (foldsApplication && !sheetOpen && holds('application-as-filed')) {
      setSheetOpen(true)
      opened = true
    }
    if (!taxOpen && holds('tax-order-of-payment')) {
      setTaxOpen(true)
      opened = true
    }

    return opened
  }

  /*
   * ── The printable forms (request B, 19 October 2026) ────────────────────
   *
   * The business permit application to anyone who can open this filing; an
   * office's own sheet to the office reading it, and every filled sheet to
   * BPLO, whose payload carries them all (`app.office_forms` is already
   * filtered server-side to the sheets this reader may see). A sheet nobody
   * filled in has nothing to print, so it gets no button — the shared
   * `printableOfficeSheets` (lib/applicationForms) makes that call, the same
   * one the applicant's screens make.
   */
  const printableSheets = printableOfficeSheets(officeForms)
  async function downloadFormPdf(key: string, save: () => Promise<void>) {
    // aria-disabled does not stop a click; this does, so one press is one file.
    if (formPdfBusy !== null) return
    setFormPdfBusy(key)
    setFormPdfError(null)
    try {
      await save()
    } catch (err) {
      setFormPdfError(toApiError(err).message)
    } finally {
      setFormPdfBusy(null)
    }
  }

  return (
    <FieldEdits.Provider
      /*
       * Null outside Edit mode, which is what every box reads to decide
       * whether it is a record or a control. One switch, so "View" cannot
       * mean read-only in one section and editable in another.
       */
      value={
        editing
          ? {
              values: fieldEdits,
              errors: fieldEditErrors,
              set: (key, value) => setFieldEdits((prev) => ({ ...prev, [key]: value })),
              mayEdit: (key) =>
                data.department.code === (editRules.data?.business.office ?? 'BPLO') &&
                (editRules.data?.business.clerical ?? []).includes(key),
              /*
               * A clearance office meets BPLO's form as carried-over context
               * (client: fields from the BP application are BPLO's), so its
               * lock says whose they are rather than sending it to Return.
               */
              lockTip:
                data.department.code === (editRules.data?.business.office ?? 'BPLO')
                  ? LOCKED_TOOLTIP
                  : 'From the business permit form — only BPLO can correct it.',
            }
          : null
      }
    >
    <FieldCorrections.Provider value={correctionsByTarget}>
    <ReturnRounds.Provider value={returnHistory.rounds}>
    {/* Not re-indented: see the note in this patch — two spaces across
        2,200 lines would rewrite the sheet's blame to move nothing. */}
    <div>
      {backLink}

      {/*
        ── The sticky bar: who, where it stands, the decision, the way round ──

        Client, 19 October 2026: the officer's actions "stay visible while
        scrolling", with "a slim section jump bar at the top … that stays
        visible". So the header — business, tracking ID, status, Mode, Save
        and the decision buttons — and the jump bar under it ride at the top
        of the window together. Kept to two short rows (about 90px at
        1366×768) so the sheet keeps the rest of the screen.

        `data-review-sticky` is how the jump bar and the search measure it,
        so a section scrolled to lands below the bar rather than under it.
        `pr-14` on the first row keeps it clear of the notification bell,
        which is fixed to the window's top-right corner.
      */}
      <div
        data-review-sticky
        className="sticky top-0 z-[15] -mx-4 mb-3 border-b border-line bg-canvas px-4 pb-1.5 pt-2 lg:-mx-10 lg:px-10"
      >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 pr-14">
        <div className="min-w-0 flex-1 basis-full sm:basis-auto">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
            <h1 className="min-w-0 truncate text-lg font-bold text-ink">
              {business.name ?? app.tracking_id}
            </h1>
            {/*
              The Business Account No., as on Manage Applications (client, 20
              October 2026: "why Tracking ID again? Show BAN instead."). A
              business that has none yet — a first filing not yet issued —
              still shows its tracking ID rather than nothing.
            */}
            <span className="tnum text-xs font-semibold text-ink-muted">{business.ban ?? app.tracking_id}</span>
            {businessRemoved && (
              <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                Business removed from the register
              </span>
            )}
          </div>
          {/* The status, where the progress rail used to be (see `statusChip`). */}
          <div className="mt-0.5">{statusChip}</div>
        </div>
        {/*
          Says so when it is not true. It read "All Changes Saved" with
          typed corrections sitting unsaved in either buffer, and nothing
          autosaves here (tester, 5 October 2026).
        */}
        <span
          role="status"
          className={`hidden items-center gap-1.5 text-xs italic xl:flex ${
            unsavedEdits ? 'font-semibold text-s-orange-ink' : 'text-ink-muted'
          }`}
        >
          <CloudIcon />
          {unsavedEdits ? 'Unsaved changes' : 'All Changes Saved'}
        </span>        {decided ? (
          <span
            className={`text-lg font-bold underline underline-offset-4 ${rejected ? 'text-s-red' : 'text-s-green'}`}
          >
            {rejected ? 'Rejected' : 'Approved'}
          </span>
        ) : heldByAnother ? (
          /*
           * Named, not merely disabled.
           *
           * "Read only" on its own tells an officer the screen is broken. The
           * one fact that makes it make sense is WHOSE case it is, and the one
           * thing they can do about it — ask the super admin — belongs in the
           * same sentence. The Mode control goes with the buttons: offering
           * "Edit" on a sheet that cannot be edited is the same false promise
           * one level up.
           */
          <p className="rounded-lg bg-s-orange-tint px-3 py-1.5 text-xs font-medium text-s-orange-ink">
            {holderName ? (
              <>
                Officer in charge: <span className="font-bold">{holderName}</span>. Read-only for
                you — the Super Administrator can reassign it.
              </>
            ) : (
              <>This filing is with another officer, so it is read-only for you.</>
            )}
          </p>
        ) : withdrawn ? null : !heldByMe ? (
          /* Nobody holds it yet: Edit opens once it is assigned to this officer. */
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="text-xs font-medium text-ink-secondary">Assign this to yourself to edit it.</p>
            <button
              type="button"
              onClick={() => void claimForEdit()}
              aria-disabled={claimingForEdit || undefined}
              className="inline-flex items-center justify-center whitespace-nowrap rounded-full bg-royal px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-royal-hover aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            >
              {claimingForEdit ? 'Assigning…' : 'Assign to Me'}
            </button>
            {claimError && <p className="text-xs font-medium text-s-red">{claimError}</p>}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2.5">
              <span
                id="review-mode-label"
                className="sr-only text-[11px] sm:not-sr-only font-bold uppercase tracking-wide text-ink-muted"
              >
                Mode
              </span>
              <div role="group" aria-labelledby="review-mode-label">
                <FilterPills options={MODE_OPTIONS} value={mode} onChange={setMode} />
              </div>
            </div>
            {/*
              ── Save, and only while there is something to save ──────────

              The client asked for it here, beside View/Edit, and for the
              edits NOT to autosave. Both are the same point: an applicant
              editing their own draft loses nothing by an early save, while
              an officer rewriting a submitted declaration is making a
              record, and a record is made on purpose.

              Hidden rather than disabled when the buffer is empty. A
              permanently greyed button beside two live pills reads as a
              broken screen; its appearing the moment a box changes is
              also the plainest way to say the change is not saved yet.

              Pressable while invalid, pointing at the count. A disabled
              button is skipped by the tab order, so the one control that
              would explain the situation is the one a screen-reader user
              never reaches (WCAG 3.3.1) — the same reasoning as
              `confirmDescribedBy` on ProtoModal.
            */}
            {editing && fieldEditsDirty && (
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => fieldEditsValid && setConfirmFieldSave(true)}
                  aria-describedby={fieldEditsValid ? undefined : 'field-edit-invalid'}
                  className={`rounded-md px-4 py-1.5 text-sm font-semibold text-white ${
                    fieldEditsValid ? 'bg-s-green hover:brightness-110' : 'bg-ink-muted'
                  }`}
                >
                  Save changes
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFieldEdits({})
                    setFieldSaveError(null)
                  }}
                  className="rounded-md border border-line px-3 py-1.5 text-sm font-semibold text-ink-secondary hover:bg-input"
                >
                  Discard
                </button>
                {fieldEditsValid ? (
                  <span className="text-xs font-medium text-ink-muted">
                    {Object.keys(fieldEdits).length} unsaved
                    {Object.keys(fieldEdits).length === 1 ? ' change' : ' changes'}
                  </span>
                ) : (
                  <span
                    id="field-edit-invalid"
                    role="alert"
                    className="text-xs font-semibold text-s-red"
                  >
                    {Object.keys(fieldEditErrors).length} field
                    {Object.keys(fieldEditErrors).length === 1 ? '' : 's'} need fixing before
                    this can be saved.
                  </span>
                )}
                {fieldSaveError !== null && (
                  <span role="alert" className="text-xs font-semibold text-s-red">
                    {fieldSaveError}
                  </span>
                )}
              </div>
            )}
            {editing && (
              <>
                {mayRejectFiling && (
                  <button
                    type="button"
                    onClick={() => setPopup('reject')}
                    disabled={busy}
                    className="rounded-md bg-s-red px-4 py-1.5 text-sm font-semibold text-white underline underline-offset-2 hover:brightness-110 disabled:opacity-60"
                  >
                    Reject
                  </button>
                )}
                {/*
                  ── An office's own refusal, added 24 September 2026 ─────────

                  Shown to the five clearance offices and NOT to BPLO, which is
                  what `!canReject` selects for: BPLO's refusal is the button
                  above, which ends the filing, and the API refuses this one
                  from BPLO's seat anyway (`WorkflowService::rejectAssignment`)
                  because refusing the BUSINESS row would suspend the permit
                  that row issued.

                  Named "Reject this permit" and not "Reject". It sits three
                  inches from a button that ends the whole application, in a
                  product where both words appear on the same screen, and the
                  two words that differ are the ones that say which is which.

                  Red like BPLO's, because both are refusals and an officer
                  should not have to work out that theirs is the gentler red.
                  What differs is stated in `decisionNote` under the row.
                */}
                {mayRefusePermit && (
                  <button
                    type="button"
                    onClick={() => setPopup('reject_permit')}
                    disabled={busy}
                    className="rounded-md bg-s-red px-4 py-1.5 text-sm font-semibold text-white underline underline-offset-2 hover:brightness-110 disabled:opacity-60"
                  >
                    Reject this permit
                  </button>
                )}
                {/*
                 * Every office's own negative decision, in the header beside
                 * Approve rather than buried at the foot of the sheet. For the
                 * six offices that cannot reject, this IS their reject button —
                 * item 80's complaint was that the screen appeared to offer them
                 * no way to say no.
                 */}
                {mayReturn && (
                <button
                  type="button"
                  onClick={() => {
                    setReturnPreset([])
                    setPopup('return')
                  }}
                  disabled={busy}
                  /*
                   * Tinted fill with ink text, not `text-s-orange` on white:
                   * #f2a33c against white is about 2:1 and fails WCAG 2.1 AA at
                   * this size. The border carries the caution hue; the label
                   * stays readable.
                   */
                  className="rounded-md border-2 border-s-orange bg-s-orange-tint px-4 py-1.5 text-sm font-semibold text-ink underline underline-offset-2 hover:brightness-95 disabled:opacity-60"
                >
                  Return with remarks
                </button>
                )}
                {/*
                 * ── Approve is shut until the filing has a category ────────
                 *
                 * The client: "The admin must not approve the application
                 * unless an Application category is chosen." The server refuses
                 * it for real (WorkflowService::requireProcessingCategory);
                 * this is so the officer learns it before pressing rather than
                 * from a red bar afterwards.
                 *
                 * `aria-disabled`, not `disabled`, and the distinction is the
                 * accessibility of the rule rather than a style choice. A
                 * `disabled` button leaves the tab order, so a keyboard or
                 * screen-reader user meets a control that is simply not there
                 * and no explanation of why — `aria-describedby` on a control
                 * nobody can reach announces nothing. Shut-but-focusable keeps
                 * the button, its state and its reason together, which is the
                 * same pattern as Save category below and the inspection
                 * decision buttons. `disabled={busy}` stays: an in-flight
                 * request is a transient the officer must not double-fire, not
                 * a rule they need read to them.
                 *
                 * Only Approve. Return with remarks and Reject are untouched on
                 * purpose — a filing that is being sent back or refused never
                 * enters a processing clock, so demanding a tier first would
                 * block an officer for a field nothing will ever measure.
                 */}
                {/*
                  The one thing an office CAN do while the applicant holds
                  the filing: change what it asked for.

                  A second Return is not offered and should not be — the
                  filing is not the office's to send back, and bouncing it
                  would interrupt a repair already under way. But an officer
                  who spots a second problem, or reads their own remark back
                  and finds it unclear, had nothing at all until now: they
                  waited for the resubmission and returned it again, and the
                  applicant paid for the omission with a whole extra round
                  trip. See WorkflowService::amendMainFormReturn.
                */}
                {withApplicant && mayAmendReturn && (
                  <button
                    type="button"
                    onClick={() => setPopup('amend')}
                    disabled={busy}
                    className="rounded-md border border-royal px-3 py-1.5 text-sm font-semibold text-royal transition-colors hover:bg-royal-tint disabled:opacity-60"
                  >
                    Change what you asked for
                  </button>
                )}
                {/*
                  Withheld while the applicant holds it. `approveMainForm`
                  refuses anything that is not For Approval, so before this
                  the officer met a 422 for pressing a button the page had
                  offered them — the worst shape for a rule, since the
                  screen and the server disagreed in front of them.
                */}
                {!withApplicant && (
                <button
                  type="button"
                  /*
                   * Opens the confirmation; `approve` runs from the dialog.
                   * The `categoryMissing` guard stays inside `approve` where
                   * it was — it is the API's rule restated, not part of
                   * asking the officer whether they are sure.
                   */
                  onClick={() => {
                    // Shut while the amendment waits; the amber line says why.
                    if (amendmentWait.length > 0) return
                    if (ticksOtherPermits && otherPermitIds.length === 0) {
                      setActionError('Tick the other permits this business needs.')

                      return
                    }
                    setConfirmingApprove(true)
                  }}
                  disabled={busy}
                  aria-disabled={categoryMissing || amendmentWait.length > 0}
                  aria-describedby={
                    categoryMissing
                      ? 'approve-blocked-why'
                      : amendmentWait.length > 0
                        ? 'approve-waiting-why'
                        : undefined
                  }
                  className={`rounded-md px-4 py-1.5 text-sm font-semibold text-white underline underline-offset-2 disabled:opacity-60 ${
                    categoryMissing || amendmentWait.length > 0
                      ? 'cursor-not-allowed bg-s-green/50'
                      : 'bg-s-green hover:brightness-110'
                  }`}
                >
                  Approve
                </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
      {/*
        The jump bar and the search, the bar's second row. See `jumpItems`.
      */}
      <div className="mt-1.5 flex items-center gap-2">
        <nav aria-label="Sections of this filing" className="min-w-0 flex-1 overflow-x-auto">
          <ul className="flex items-center gap-1 whitespace-nowrap">
            {jumpItems.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => jumpTo(item.id)}
                  title={item.title}
                  aria-label={item.title}
                  className="rounded-md px-2 py-1 text-xs font-semibold text-ink-secondary hover:bg-royal-tint hover:text-royal focus:outline-none focus-visible:ring-2 focus-visible:ring-royal"
                >
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <FilingSearch containerRef={sheetRef} reveal={revealFor} version={data} />
      </div>
      </div>

      {/*
        * ── Why this one cannot be signed yet ────────────────────────────────
        *
        * A paid filing sits at an undecided `approved` until every clearance
        * is approved AND every Other Requirement is closed, and it now appears
        * in BPLO's Final Approval tab for that whole stretch — which is the
        * point: somebody has to be able to notice a filing that has stopped
        * moving. What they need on opening it is the reason, itemised. Without
        * this the sheet shows a filing with no Approve button and no
        * explanation, which reads as the product being broken.
        *
        * Counted from the payload rather than described in prose: "two permits
        * and one document" is actionable, "not ready" is not.
        */}
      {notReadyToSign && (
        <p className="mb-4 rounded-lg bg-s-orange-tint px-4 py-3 text-sm font-medium text-s-orange-ink">
          Not ready for final approval — {notReadyToSign}. It moves here on its own once the last
          one is settled.
        </p>
      )}

      {/*
        ── What the applicant corrected ────────────────────────────────────

        Only on a filing that has been round at least once. See the note at the
        head of this patch for why it sits above everything else.
      */}
      {/*
        ── Return history (client, 19 October 2026) ────────────────────────

        *"When a returned application was complied, the remark should not be
        removed."* Every round — what was asked, by whom, and what the
        applicant changed in answer — folded shut by default so it costs one
        line until opened. A clearance office sees its own sheet's rounds.

        It carries the before-and-after itself, so the older "Corrected after
        your return" block below is drawn only when there is no history to
        show (a payload from before the history endpoint existed).
      */}
      <ReturnHistory
        rounds={returnHistory.rounds}
        audience="staff"
        permitTypeCode={foldsFiledSheet ? (data.clearance?.code ?? undefined) : undefined}
        defaultOpen={false}
        className="mb-3"
      />
      {returnHistory.rounds.length === 0 && (app.corrections ?? []).length > 0 && (
        <section className="mb-3 rounded-lg bg-white px-4 py-2.5 shadow-card">
          <p className="text-[11px] font-bold uppercase tracking-wide text-royal">
            Corrected after your return
          </p>
          <ul className="mt-1.5 space-y-1">
            {(app.corrections ?? []).map((c, i) => {
              const label = mainFormTargetLabel(c.target)
              /*
                A code this build does not recognise is skipped rather than
                printed raw — `form:something_new` under a heading that says
                "Corrected" would read as a field name to an officer who has
                never seen one. Same rule `mainFormTargetLabel` states.
              */
              if (label === null) return null

              const was = (c.old_value ?? '').trim()
              const now = (c.new_value ?? '').trim()

              return (
                <li key={i} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="font-semibold text-ink">{label}</span>
                  <span className="text-ink-secondary">
                    {was === now ? (
                      // Left as it was, deliberately. Not a silent no-op.
                      <>
                        unchanged — <span className="text-ink">{now === '' ? 'still blank' : now}</span>
                      </>
                    ) : (
                      <>
                        <span className="line-through">{was === '' ? 'blank' : was}</span>
                        <span className="mx-1.5">→</span>
                        <span className="font-semibold text-ink">{now === '' ? 'blank' : now}</span>
                      </>
                    )}
                  </span>
                  {/*
                    WHEN, because this list is the order things happened in and
                    nothing else on the row says so. The client's own filing has
                    two corrections to one field a minute apart, which read as
                    two identical rows.

                    `formatDateTime` — the house date-and-time, as on the
                    timeline and the payment rows. The short date under each
                    field answers "when was this last changed" in a box too
                    narrow for a time; this answers "in what order", with a
                    full row to do it in.

                    `ml-auto` pushes it to the end on a wide row and lets it
                    wrap under on a narrow one, rather than being clamped
                    against the value it is not part of.
                  */}
                  {c.at && (
                    <span className="ml-auto whitespace-nowrap text-xs text-ink-muted">
                      {formatDateTime(c.at)}
                    </span>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {/*
        Drawn only when it has something left to say (see `modeNote`), but
        always mounted: a live region announces changes to text it already
        owns, so one mounted on the switch to Edit would stay silent.
      */}
      <p
        aria-live="polite"
        className={
          modeNote === ''
            ? 'sr-only'
            : 'mb-3 flex items-start gap-2.5 rounded-lg bg-white px-4 py-2 text-sm text-ink-secondary shadow-card'
        }
      >
        <span className={`mt-0.5 shrink-0 ${editing ? 'text-royal' : 'text-ink-muted'}`}>
          {editing ? <PencilIcon /> : <EyeIcon size={16} />}
        </span>
        <span>
          {/*
            The "Go to For Office Use Only" anchor was here until 27 September
            2026. Client: *"I don't think this link is needed. Remove this
            too."* It was added when the banner ENUMERATED the office's four
            fields and needed to answer "where are they"; the banner no longer
            names them, the panel is one screen down under its own heading, and
            a link to something already visible is one more thing to read.
          */}
          {modeNote}
        </span>
      </p>

      {/*
       * Why Approve is shut, said in the page rather than only in the button's
       * accessible description.
       *
       * `id` is what the Approve button points `aria-describedby` at, so the
       * sentence is announced with the control for a screen reader and read
       * beside it by everyone else — one string, two audiences, no duplicate
       * copy to drift apart (WCAG 2.1 AA is the product's target and 3.3.2 is
       * the clause: identify what is required, not merely that something is
       * wrong).
       *
       * Rendered only when Approve is actually on screen and actually shut,
       * i.e. `editing`. In view mode there is no Approve to explain, and the
       * For Office Use panel is showing a read-only category readout the
       * officer cannot act on — pointing them at it would be a dead end.
       *
       * Amber, not red: nothing has failed. This is a precondition of an action
       * not yet taken, which is the same register as Return with remarks.
       */}
      {editing && categoryMissing && (
        <p
          id="approve-blocked-why"
          className="mb-4 rounded-lg border-l-4 border-s-orange bg-s-orange-tint px-4 py-3 text-sm text-ink"
        >
          {/*
            The instruction and where to do it. What it was ALSO saying —
            that the category sets the RA 11032 deadline, and that Return
            and Reject do not need one — is true and is not what an officer
            blocked from approving needs in the sentence telling them they
            are blocked. The picker itself names the deadline it sets.
          */}
          Choose a processing category under{' '}
          <a
            href="#for-office-use"
            className="font-semibold text-royal underline underline-offset-2 hover:no-underline"
          >
            For Office Use Only
          </a>{' '}
          before you can approve.
        </p>
      )}

      {/*
        Why Approve is shut on an amendment (client, 10 November 2026):
        amber, because nothing has failed — the move is waiting for CPDO.
      */}
      {amendmentWait.length > 0 && app.status === 'for_approval' && (
        <p
          id="approve-waiting-why"
          role="status"
          className="mb-4 rounded-lg border-l-4 border-s-orange bg-s-orange-tint px-4 py-3 text-sm text-ink"
        >
          {amendmentWaitLine}.
        </p>
      )}

      {/*
        BPLO's ticks, above the error line so the refusal reads under the
        boxes it is about. Edit mode only, because Approve is; never on a
        filing the applicant holds.
      */}
      {editing && !withApplicant && ticksOtherPermits && (
        <fieldset className="mb-4 rounded-lg border border-line bg-white px-4 py-3">
          <legend className="px-1 text-sm font-bold text-ink">
            Other permits this business needs
          </legend>
          <div className="mt-1 flex flex-wrap gap-x-6 gap-y-2">
            {otherPermitChoices.map((choice) => (
              <label key={choice.id} className="flex items-center gap-2 text-sm text-ink">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-royal"
                  checked={otherPermitIds.includes(choice.id)}
                  onChange={(e) => {
                    setActionError(null)
                    setOtherPermitIds((ids) =>
                      e.target.checked ? [...ids, choice.id] : ids.filter((x) => x !== choice.id),
                    )
                  }}
                />
                {choice.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {chosenOtherPermits.length > 0 && (
        <p className="mb-4 text-sm text-ink-secondary">
          <span className="font-semibold text-ink">Other permits:</span>{' '}
          {chosenOtherPermits.join(', ')}
        </p>
      )}

      {actionError && (
        <p className="mb-4 rounded-lg bg-s-red-tint px-4 py-3 text-sm font-medium text-s-red">
          {actionError}
        </p>
      )}

      {/*
        The progress rail stood here, above the form, until 19 October 2026;
        the status chip in the sticky bar replaces it (see `statusChip`).
      */}      <div className="flex items-start gap-8">
        {/* ── The form sheet ── */}
        <div
          ref={sheetRef}
          className="min-w-0 flex-1 rounded-sm bg-white px-4 py-5 shadow-card sm:px-7"
        >
          {/*
           * ── Whose review this is, at the top of the sheet (SEP-4) ─────────
           *
           * This read "Business Permit & Licensing Office · Admin Review" for
           * every one of the seven offices, so a sanitary officer opened a
           * sheet announcing itself as somebody else's, lettered A–E after
           * somebody else's paper form, with their own four questions in
           * Section D. That is most of why the client believed there was a leak
           * on parts of this page where there is none: "I should only see the
           * SANITARY PERMIT".
           *
           * The office name is the reader's own now. The BPLO form identity is
           * not deleted, because it is TRUE and it is what the applicant
           * actually filled in — it moves down to the form-reference line where
           * it belongs, phrased as the source of the record rather than as the
           * owner of the screen.
           */}
          {/*
            The Application No. that sat on the right of this heading is in
            the sticky bar now, beside the business name — said once.
          */}
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-royal">
                {data.department.name} · Application Review
              </p>
              {/*
                The Occupancy Permit's yearly inspection was filed on no form:
                the system opened it on the permit's due date (client,
                20 October 2026). Said once, here, instead of a form reference.
              */}
              {app.application_type === 'annual_inspection' ? (
                <>
                  <h2 className="text-base font-bold text-ink">Annual inspection</h2>
                  <p className="text-xs text-ink-muted">
                    Opened on the Occupancy Permit’s inspection date · no fee
                  </p>
                </>
              ) : (
                <>
                  <h2 className="text-base font-bold text-ink">
                    Application for {TYPE_TITLES[app.application_type] ?? app.application_type} Business
                    Permit
                  </h2>
                  <p className="text-xs text-ink-muted">
                    Filed on the BPLO business permit form · Form Ref:{' '}
                    {businessPermitFormCode(app.application_type)} · v2.0
                  </p>
                </>
              )}
            </div>
            {/*
              The printable forms (request B). Every reader of the filing gets
              the business permit application; the office sheets follow
              `printableSheets`. Each button names its form in full for a
              screen reader — six buttons reading "PDF" are six identical stops.
            */}
            <div className="flex flex-wrap items-center gap-1.5">
              {app.application_type !== 'annual_inspection' && (
              <button
                type="button"
                onClick={() =>
                  void downloadFormPdf('BUSINESS', () =>
                    downloadBusinessPermitForm(app.id, app.tracking_id, app.application_type),
                  )
                }
                aria-disabled={formPdfBusy !== null || undefined}
                aria-label="Download application form (PDF)"
                className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-xs font-semibold text-royal hover:bg-royal-tint aria-disabled:opacity-60"
              >
                <DownloadIcon size={13} />
                {formPdfBusy === 'BUSINESS' ? 'Preparing…' : 'Application form (PDF)'}
              </button>
              )}
              {printableSheets.map((sheet) => (
                <button
                  key={sheet.code}
                  type="button"
                  onClick={() =>
                    void downloadFormPdf(sheet.code, () =>
                      downloadOfficeSheet(app.id, sheet.code, app.tracking_id),
                    )
                  }
                  aria-disabled={formPdfBusy !== null || undefined}
                  aria-label={`Download ${sheet.label} form (PDF)`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-xs font-semibold text-royal hover:bg-royal-tint aria-disabled:opacity-60"
                >
                  <DownloadIcon size={13} />
                  {formPdfBusy === sheet.code ? 'Preparing…' : `${sheet.label} (PDF)`}
                </button>
              ))}
            </div>
          </div>
          {formPdfError && (
            <p role="alert" className="mt-2 text-xs font-semibold text-s-red">
              {formPdfError}
            </p>
          )}
          <div className="mt-2 border-b-2 border-royal" />

          {/*
           * ── The reader's own clearance, before anyone else's paperwork ────
           *
           * The office's own questionnaire used to sit in Section D, after two
           * sections of BPLO registration data and one of documents — roughly
           * 1,200 lines of another office's form before the four answers that
           * ARE this officer's clearance. Sorting it first inside Section D was
           * the right instinct at the wrong altitude, so it is hoisted out
           * whole.
           *
           * Sections A, B, C and E stay exactly where they are and are NOT
           * hidden. They are the applicant's own particulars and every office
           * on the filing needs them: the address and barangay or the inspector
           * cannot find the premises, the PSIC line which is precisely what
           * CENRO reviews, the uploaded requirements, and the floor area CPDO's
           * fee is charged per square metre of. "SANITARY PERMIT ONLY" taken
           * literally deletes all of that; the workable reading is "lead with
           * my office, stop showing me other offices' files", which is this
           * block plus the server-side filter on `office_forms`.
           *
           * Absent for BPLO and admin, and correctly so: the BUSINESS permit
           * type carries no office form, so BPLO has no sheet of its own to
           * lead with and goes straight to the record it coordinates.
           */}
          {/*
            ── What this approval rests on, for the office that signs it ───────

            First on the sheet at For Final Approval, because it is the whole of
            what BPLO is relying on. See `restsOn` for how it is assembled and
            why it is not hardcoded to five rows.
          */}
          {bploReadsClearances && restsOn.length > 0 && (
            <section id="review-clearances" className="mt-5">
              <h2 className="text-[15px] font-bold uppercase tracking-wide text-ink">
                The clearances this permit rests on
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                {/*
                  Counted, and stated as already-true rather than as something
                  to check: readiness is what produced this state, so every row
                  below is approved by construction. Telling an officer to
                  "verify all clearances are complete" would be asking them to
                  re-check a precondition.

                  Two tenses, because this block outlived the stage it was built
                  for. On a renewal BPLO is still about to sign, so the sentence
                  points forward. On an approved filing — which is now every new
                  application, the permit having been issued the moment the last
                  clearance landed — it is a record, and "before you issue"
                  would be instructing somebody to do a thing already done.
                */}
                All {restsOn.length} {restsOn.length === 1 ? 'clearance is' : 'clearances are'}{' '}
                approved.{' '}
                {app.status === 'approved'
                  ? 'The Business Permit was issued on the strength of them — open any to read what was granted.'
                  : 'Open any of them before you issue the Business Permit.'}
              </p>

              {permitPdfError !== null && (
                <p
                  role="alert"
                  className="mt-3 rounded-md border border-s-red bg-s-red-tint px-3 py-2 text-sm text-ink"
                >
                  {permitPdfError}
                </p>
              )}

              <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                {restsOn.map(({ permit, certificate, inspection }) => (
                  <li
                    key={permit.code}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5"
                  >
                    <span className="shrink-0 text-s-green" aria-hidden="true">
                      <CheckCircleFilledIcon size={18} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="text-sm font-bold text-ink">{permit.name}</span>{' '}
                      <span className="text-xs text-ink-secondary">
                        {/*
                          The office, the date it decided, and the visit's
                          result — the three facts that make the approval
                          checkable rather than merely asserted. Each is
                                                    omitted when absent rather than
                          printed as a dash: an old filing may have no
                          inspection row, and "Inspection: —" reads as a visit
                          that produced nothing.
                        */}
                        {officeOf.get(permit.code) ?? 'Issuing office'}
                        {permit.decided_at !== null &&
                          ` · approved ${formatDate(permit.decided_at)}`}
                        {inspection?.result_label != null &&
                          ` · inspection ${inspection.result_label.toLowerCase()}`}
                      </span>
                    </span>
                    {certificate !== null ? (
                      <span className="flex shrink-0 items-center gap-3">
                        <span className="tnum text-xs text-ink-muted">
                          {certificate.permit_number}
                        </span>
                        {/*
                          ── Both acts, and neither is a link ─────────────────

                          View opens the certificate in a tab; Download saves
                          it. They are genuinely different jobs — reading the
                          five before signing, versus keeping a copy — and the
                          reading one is the common case here.

                          Neither is an <a href>, because `/permits/{id}/pdf`
                          is Bearer-authenticated and a plain link answers 401.
                          An earlier pass had View as a <Link> to
                          `/staff/permits/{id}`, which is worse than a 401: no
                          such route exists. The permit detail page is
                          registered at `/permits/:id` inside the APPLICANT
                          shell, so the link 404'd, and pointing an officer into
                          the applicant shell would hand them citizen
                          navigation on a staff task. A staff-side permit page
                          is still worth having; it needs a route, a shell and a
                          decision about what an officer sees that an owner does
                          not, and it is not needed to read a PDF.
                        */}
                        <button
                          type="button"
                          onClick={() => void viewCertificate(certificate)}
                          disabled={permitPdfBusy === certificate.id}
                          aria-label={`View the ${permit.name} certificate`}
                          className="text-sm font-semibold text-royal underline underline-offset-2 hover:text-royal-hover disabled:opacity-60"
                        >
                          View
                        </button>
                        <button
                          type="button"
                          onClick={() => void downloadCertificate(certificate)}
                          disabled={permitPdfBusy === certificate.id}
                          aria-label={`Download the ${permit.name} certificate`}
                          className="text-sm font-semibold text-royal underline underline-offset-2 hover:text-royal-hover disabled:opacity-60"
                        >
                          {permitPdfBusy === certificate.id ? 'Preparing…' : 'Download'}
                        </button>
                      </span>
                    ) : (
                      /*
                       * Approved with no certificate row. Real on filings that
                       * predate certificate issuance, and worth saying plainly
                       * rather than showing two buttons that 404.
                       */
                      <span className="shrink-0 text-xs text-ink-muted">
                        Approved · no certificate on file
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/*
            ── What this amendment asks to change ──────────────────────────────

            The whole of the work on an amendment, so it leads. BPLO is deciding
            one question — should the register say this instead — and the answer
            needs the two values side by side and the affidavit that asks for it.

            Drawn for any reader of the filing, not just BPLO: an amendment only
            ever reaches BPLO, so a permission gate here would guard a door
            nobody else can reach while making the block look optional.

            `requested_changes` is null on anything that is not an amendment,
            and an EMPTY array on an amendment asking for nothing — which is a
            filing to refuse, not approve, so it gets its own sentence rather
            than rendering as an absent block.
          */}
          {app.requested_changes !== null && (
            <section id="review-changes" className="mt-5">
              <h2 className="text-[15px] font-bold uppercase tracking-wide text-ink">
                The changes this amendment asks for
              </h2>

              {app.requested_changes.length === 0 ? (
                <p className="mt-1 rounded-lg border border-s-red bg-s-red-tint px-4 py-3 text-sm text-ink">
                  This amendment names no change at all. There is nothing to
                  apply, so it should be returned rather than approved.
                </p>
              ) : (
                <>
                  {app.status === 'approved' && (
                    <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                      Applied to the business record. What each detail replaced is kept beside it.
                    </p>
                  )}

                  <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                    {app.requested_changes.map((row) => {
                      /*
                        Before → after, and WHICH before depends on when you are
                        reading. Until approval it is the register as it stands;
                        afterwards it is `old_value`, captured at the moment the
                        change was written. A business whose area was corrected
                        in between would otherwise show a "before" that was
                        already gone by the time the amendment landed.
                      */
                      const applied = row.applied_at !== null
                      /*
                        Resolved first, raw second. `*_label` is null for
                        anything that already reads as itself — a floor area, a
                        street — so the fallback is the normal case and the
                        lookup is the exception.
                      */
                      const before = applied
                        ? (row.old_label ?? row.old_value)
                        : (row.current_label ?? row.current_value)
                      const after = row.new_label ?? row.new_value

                      return (
                        /*
                          One line per change as text (client, 19 October
                          2026): the detail, what it is now, what is asked.
                        */
                        <li
                          key={row.field}
                          className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-1.5"
                        >
                          <span className="min-w-[10rem] text-sm font-semibold text-ink">
                            {row.label}
                          </span>
                            <span className="text-[13px] text-ink-secondary">
                              <span className="text-ink-muted">
                                {applied ? 'Was: ' : 'Now: '}
                              </span>
                              {before ?? <span className="italic text-ink-muted">not recorded</span>}
                            </span>
                            <span aria-hidden="true" className="text-ink-muted">
                              →
                            </span>
                            <span className="text-[13px] font-semibold text-ink">
                              <span className="font-normal text-ink-muted">
                                {applied ? 'Now: ' : 'Asked for: '}
                              </span>
                              {after ?? (
                                <span className="italic font-normal text-ink-muted">cleared</span>
                              )}
                            </span>
                          {applied && (
                            <span className="ml-auto text-xs font-semibold text-s-green">
                              Applied {formatDate(row.applied_at as string)}
                            </span>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
            </section>
          )}

          {/*
            ── The clearances this filing is NOT renewing ──────────────────────

            Client, 18 September 2026: *"an other permit can be reused for a
            business permit renewal as long as this other permit is still
            valid/not expired."* So on a January renewal the applicant ticks the
            Business Permit and nothing else, `restsOn` above is EMPTY, and the
            block that is supposed to show BPLO the five certificates showed a
            filing with nothing on it at all.

            These rows come off the BUSINESS instead (`clearance_standing`), so
            the check the client says this stage exists for can actually be made:
            every required clearance, the certificate held against it, and when
            it runs out.

            Warned, not blocked — §5 of docs/renewal-2026-09-17.md. A gap is
            drawn in red and Approve stays enabled, because the counter may have
            a reason to pass a filing whose FSIC lapsed last week, and an LGU
            that cannot do that here does it on paper instead.

            Rows already on the filing are skipped: `restsOn` covers those in
            full, with their inspection and decision dates, and showing a permit
            twice under two headings invites the reader to treat the thinner
            entry as the whole story.
          */}
          {bploReadsClearances && carriedClearances.length > 0 && (
            <section className="mt-5">
              <h2 className="text-[15px] font-bold uppercase tracking-wide text-ink">
                Clearances already on file
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                Not part of this filing — these are certificates the business already holds and is
                not renewing.{' '}
                {carriedGaps > 0 ? (
                  <span className="font-semibold text-s-red">
                    {carriedGaps} {carriedGaps === 1 ? 'needs' : 'need'} your attention before you
                    issue the Business Permit.
                  </span>
                ) : (
                  'All of them are still in date.'
                )}
              </p>

              <ul className="mt-2 space-y-1.5">
                {carriedClearances.map((row) => {
                  /*
                    Word first, colour second — the same rule the applicant's
                    permit picker follows. A reader who cannot see the red still
                    gets "Expired 14 Aug 2026".
                  */
                  const note =
                    row.state === 'missing'
                      ? {
                          text: 'No certificate on record for this office',
                          cls: 'text-s-red',
                        }
                      : row.state === 'expired'
                        ? {
                            text: `Expired${row.valid_until ? ` ${formatDate(row.valid_until)}` : ''}`,
                            cls: 'text-s-red',
                          }
                        : row.state === 'unknown'
                          ? {
                              text: 'No expiry date on record',
                              cls: 'text-ink',
                            }
                          : row.state === 'expiring'
                            ? {
                                text: `Expires ${row.valid_until ? formatDate(row.valid_until) : 'soon'}${
                                  row.days_until_expiry !== null
                                    ? ` — ${row.days_until_expiry} ${row.days_until_expiry === 1 ? 'day' : 'days'} left`
                                    : ''
                                }`,
                                cls: 'text-ink',
                              }
                            : !permitExpires({ permit_type_code: row.permit_type_code })
                              ? {
                                  // The Occupancy Permit never expires (lib/permitTerm.ts).
                                  text: `No expiry · ${nextInspectionLabel(row.valid_until)}`,
                                  cls: 'text-ink-secondary',
                                }
                              : {
                                  text: `Valid to ${row.valid_until ? formatDate(row.valid_until) : 'an unrecorded date'}`,
                                  cls: 'text-ink-secondary',
                                }
                  const gap = row.state === 'missing' || row.state === 'expired'

                  return (
                    <li
                      key={row.permit_type_code}
                      className={`flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-1.5 ${
                        gap ? 'border-s-red bg-s-red-tint' : 'border-line bg-white'
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-bold text-ink">
                          {row.permit_type_name}
                        </span>
                        <span className={`mt-0.5 block text-xs ${note.cls}`}>
                          {row.department_code ?? 'Issuing office'} · {note.text}
                        </span>
                      </span>
                      {row.permit_number !== null && (
                        <span className="tnum shrink-0 text-xs text-ink-muted">
                          {row.permit_number}
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {/*
            ── This office refused this permit once ──────────────────────────

            Drawn whenever the permit carries a `rejected_at`, INCLUDING after
            the applicant has re-applied and it reads For Approval again —
            which is the case it exists for.

            When the sheet is handed back in, `submitClearanceForm` clears the
            remarks, because the instruction has been answered. The row then
            returns to this queue looking exactly like a first submission, and
            the form itself is unchanged unless the applicant changed it — one
            office form row per permit per filing, never one per attempt. So
            an officer could approve, in good faith, the identical sheet their
            own office turned down the week before.

            The remedy is shown beside the reason because it is what the
            officer asked for. Re-reading their own instruction is how they
            judge whether it was met.
          */}
          {data.clearance?.rejected_at && (
            <section className="mt-4 rounded-lg border border-s-red bg-s-red-tint px-4 py-3">
              <p className="text-[11px] font-bold uppercase tracking-wide text-s-red">
                Your office refused this permit on {formatDate(data.clearance.rejected_at)}
              </p>
              {data.clearance.rejection_note && (
                <p className="mt-1.5 text-sm italic leading-relaxed text-ink">
                  “{data.clearance.rejection_note}”
                </p>
              )}
              {data.clearance.rejection_remedy && (
                <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
                  You asked for: “{data.clearance.rejection_remedy}”
                </p>
              )}
              {/*
                The one thing the banner cannot show them, said plainly: the
                form carries its previous answers between attempts, so "it
                looks the same" is not evidence either way.
              */}
              <p className="mt-2 text-xs text-ink-muted">
                Their answers carry over when they apply again, so check what changed rather
                than whether the form looks new.
              </p>
            </section>
          )}

          {/*
            Issue #99 — "the whole initial-approval form should stay visible to
            BPLO; hide it only from the other five offices" — is not an
            instruction to delete A, B, C and E for a clearance office while it
            is still working. WHEN the five stop seeing the form is settled
            above, at `nothingLeftForThisOffice`, and it is the moment their own
            review is in: an office cannot review a filing it is not allowed to
            read.
          */}
          {ownOfficeForms.map((form) => {
            /*
             * `form_saved` is the server saying whether the applicant has
             * actually answered anything here.
             *
             * This block used to render only sheets that had been SAVED, so a
             * filing whose applicant had applied but not yet opened the form
             * showed nothing at all — the CENRO report of 9 September 2026,
             * "why do I only see the BPLO application form only". Every
             * form-bearing sheet on the filing now arrives whether or not it
             * has been filled in, which fixes the absence but creates a new way
             * to be misread: a sheet carrying only derived answers looks
             * identical to one the applicant completed. So it says which.
             */
            /*
             * Filtered and labelled rather than dumped.
             *
             * `OFFICE_FORM_INTERNAL_KEYS` carries the markers that say which
             * OTHER sheet owns a shared question — machinery the applicant
             * never sees, which was printed here as though they had answered
             * "OCCUPANCY" to a field called Occupancy Shared Source.
             *
             * `officeFormFieldLabel` gives each office its own paper's
             * wording: humanising the key produced "Fsec No" for FSEC No., and
             * one label for a box BFP calls "Type of Occupancy / Business
             * Nature" and OBO calls "Use / Character of Occupancy".
             */
            const entries = Object.entries(form.form_data ?? {})
              .filter(([key]) => !OFFICE_FORM_INTERNAL_KEYS.includes(key))
              /*
               * In the order the office's own paper asks, not the order
               * the applicant happened to type. `form_data` is JSON and
               * its key order is an accident of filling-in, so an officer
               * reconciling this against the printed form was reading
               * down one and hunting in the other — the fault the client
               * had fixed on BPLO's sheet in September, which the five
               * clearance offices never got.
               */
              .sort(
                ([a], [b]) =>
                  officeFormFieldRank(form.permit_type_code, a) -
                  officeFormFieldRank(form.permit_type_code, b),
              )
            return (
              <section
                key={form.permit_type_code}
                id={`sheet-${form.permit_type_code}`}
                className="mt-4 rounded-lg border border-royal/30 bg-royal-tint px-4 py-3"
                aria-label={`Your office’s form — ${form.permit_type_name ?? form.permit_type_code}`}
              >
                <p className="text-[11px] font-bold uppercase tracking-wide text-royal">
                  Your office · {data.department.name}
                </p>
                <h2 className="text-sm font-bold text-ink">
                  {form.permit_type_name ?? form.permit_type_code} — the clearance you are deciding
                </h2>
                {/*
                  The paper this sheet IS, named the way the applicant's
                  own screen names it. An officer reconciling the two
                  should be able to see at a glance that they are looking
                  at the same form, and the form code is how that is said
                  in the office.
                */}
                {officeFormMeta(form.permit_type_code) !== undefined && (
                  <p className="text-xs text-ink-secondary">
                    {officeFormMeta(form.permit_type_code)?.title} ·{' '}
                    <span className="tnum">{officeFormMeta(form.permit_type_code)?.ref}</span>
                  </p>
                )}
                {form.form_saved === false && (
                  <p className="mt-2 rounded-md border border-s-orange bg-s-orange-tint px-3 py-1.5 text-sm text-ink">
                    <span className="font-semibold">Not filled in yet.</span>
                  </p>
                )}
                {entries.length === 0 ? (
                  <p className="mt-3 text-sm text-ink-secondary">
                    The applicant recorded no answers on your office’s form.
                  </p>
                ) : (
                  <div className={`mt-2 ${SHEET_GRID_12}`}>
                    {entries.map(([key, value]) =>
                      /*
                       * ── Which answers the office may correct here ──────
                       *
                       * Group 2 of OfficerEditRules only — a clerical line the
                       * sheet itself asks (OBO's Tel. No., an owner address),
                       * with a reason (19 October 2026). Everything else the
                       * applicant declared is locked and says so; the
                       * issuance dates are the office's own and are filled
                       * under For Office Use Only. A derived answer is never
                       * offered: the API writes it over whatever is sent
                       * (`$derived + $formData`, tester 5 October 2026).
                       */
                      editing &&
                      !officeFormKeyIsDerived(form.permit_type_code, key, form.form_data) &&
                      (editRules.data?.sheets[form.permit_type_code]?.clerical ?? []).includes(key) ? (
                        <div key={key} className={`min-w-0 ${spanForAnswer(officeFormValueText(key, value))}`}>
                          <p className="text-xs leading-snug text-ink-muted">
                            {officeFormFieldLabel(form.permit_type_code, key)}
                          </p>
                          <CorrectionAnswer
                            code={form.permit_type_code as OfficeFormCode}
                            field={key}
                            label={officeFormFieldLabel(form.permit_type_code, key)}
                            value={
                              sheetEdits[form.permit_type_code]?.[key] ??
                              (value == null ? '' : String(value))
                            }
                            onChange={(v) => editSheet(form.permit_type_code, key, v)}
                          />
                        </div>
                      ) : (
                        <Field
                          key={key}
                          label={officeFormFieldLabel(form.permit_type_code, key)}
                          value={officeFormValueText(key, value)}
                          className={spanForAnswer(officeFormValueText(key, value))}
                          notes={[{ code: key, permitTypeCode: form.permit_type_code }]}
                          lockTip={
                            officeFormKeyIsDerived(form.permit_type_code, key, form.form_data)
                              ? 'Filled in by the system from the filing.'
                              : (editRules.data?.sheets[form.permit_type_code]?.office_use ?? []).includes(key)
                                ? 'Your office’s own entry — fill it under For Office Use Only.'
                                : undefined
                          }
                        />
                      ),
                    )}
                  </div>
                )}
                {editing && sheetEdits[form.permit_type_code] && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {/*
                      The reason a clerical correction carries (group 2). It
                      goes to the audit log beside the old and new value, and
                      to the owner in the notice that tells them.
                    */}
                    <input
                      value={sheetReason[form.permit_type_code] ?? ''}
                      onChange={(e) =>
                        setSheetReason((prev) => ({ ...prev, [form.permit_type_code]: e.target.value }))
                      }
                      maxLength={500}
                      placeholder="Reason for the correction"
                      aria-label={`Reason for correcting the ${form.permit_type_name ?? form.permit_type_code} form`}
                      className="min-w-0 flex-1 rounded-md border border-input-border bg-white px-3 py-1.5 text-sm text-ink placeholder:text-ink-muted focus:border-royal focus:outline-none sm:max-w-sm"
                    />
                    <button
                      type="button"
                      onClick={() => void saveSheet(form.permit_type_code, form.form_data ?? {})}
                      aria-disabled={sheetSaving !== null || undefined}
                      className="rounded-full bg-royal px-4 py-1.5 text-xs font-semibold text-white hover:bg-royal-hover aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                    >
                      {sheetSaving === form.permit_type_code ? 'Saving…' : 'Save corrections to this sheet'}
                    </button>
                    <span className="text-xs text-ink-muted">
                      {Object.keys(sheetEdits[form.permit_type_code]).length}
                      {Object.keys(sheetEdits[form.permit_type_code]).length === 1 ? ' answer' : ' answers'}{' '}
                      changed · recorded under your name
                    </span>
                    {sheetSaveError && (
                      <span className="text-xs font-semibold text-s-red">{sheetSaveError}</span>
                    )}
                  </div>
                )}
                {/*
                 * Says where the rest went, now that it is folded away. The
                 * old wording — "the rest of this sheet is..." — described a
                 * sheet that ran on down the page, which stopped being true
                 * the moment the disclosure below went in.
                 */}
                {form.requirements && form.requirements.length > 0 && (
                  <RequirementsRead
                    code={form.permit_type_code}
                    rows={form.requirements}
                    corrections={form.corrections ?? []}
                  />
                )}
                {/*
                  The zone the traced map puts the pin in, in place of the
                  rule-by-rule checklist (Ken, 5 October 2026), named as this
                  officer's own map key names it, code and all. No verdict, and
                  nothing at all when the zone is unknown.
                */}
                {form.permit_type_code === 'ZONING' && form.zone_at_pin && (
                  <p className="mt-4 text-sm text-ink">
                    Zone at the pin:{' '}
                    {zoneLabel(form.zone_at_pin.codes, form.zone_at_pin.name, { withCode: true })}
                  </p>
                )}
              </section>
            )
          })}

          {/*
           * ── The applicant's filed sheet, closed on arrival ────────────────
           *
           * Everything from here to the signature block is the application AS
           * FILED: Amendment From, sections A–E, the consent note and the two
           * signatures. It is present, it is reachable in one click, and it is
           * not what greets the officer.
           *
           * ── This is the THIRD position on this sheet. Read all three ──────
           *
           * 1. It rendered flat, for every status, at full height. The client:
           *    "why is the entire application form showing it should just be
           *    like the other ones where its just a box (see others)".
           * 2. It was folded behind a disclosure. The client, from an office
           *    that had ALREADY finished its review: "In reviewing the
           *    inspections (admin side), I can still see the application
           *    details. Please remove this." So it was deleted outright.
           * 3. That deletion was keyed on the FILING's status rather than on
           *    the reading office's own assignment, and it deadlocked five
           *    offices on BIZ-2026-00958 — no Approve control anywhere in the
           *    product. The INS-1 block above re-keyed it on `owesReview`.
           *
           * Collapsed-by-default is what reconciles all three rather than
           * being a fourth swing at it, and the distinction that makes it work
           * is one the earlier passes did not draw:
           *
           *   - An office that has FINISHED its review never gets here at all.
           *     The INS-1 early return hands it the compact status box and
           *     returns before this sheet is built. That is the seat the
           *     client was sitting in for complaints 1 and 2, and it is
           *     untouched — "Please remove this" is still honoured literally
           *     for the only office that said it.
           *   - An office that still OWES a review gets the sheet, because
           *     without it there is no page to decide on. What complaint 1
           *     actually objected to was the sheet's PROMINENCE — "they dont
           *     need this form exactly" — not its existence, and a closed
           *     disclosure answers prominence exactly.
           *
           * ── Why it collapses on every status, not just when deciding ──────
           *
           * The complaint is about the sheet being the thing on screen, and it
           * is the thing on screen in every status that renders it — a closed
           * record reads the same as an open review from two feet away. Gating
           * the collapse on `owesReview` would also mean the sheet's shape
           * changed under an officer at the exact moment they approved, which
           * is the one moment they are least likely to want the page to move.
           *
           * ── What stays OUT of this region, deliberately ───────────────────
           *
           * The sheet header, the office's own clearance panel above, FOR
           * OFFICE USE ONLY (Assessed Fee, Evaluator Remarks, issuance dates),
           * Assign officer-in-charge, the Tax Order of Payment and Messages.
           * Those are why the officer is on this page; the decision buttons
           * are in the header. Nothing an officer has to TYPE or PRESS is
           * behind this button — only what they may need to READ.
           *
           * ── Implementation notes ──────────────────────────────────────────
           *
           * A <button> with aria-expanded/aria-controls rather than <details>.
           * <details> was the shape of pass 2 and a passing test asserts there
           * is none on this page; a button is also the only one of the two
           * whose open state React actually controls.
           *
           * `hidden` rather than unmounting. `aria-controls` has to point at
           * an element that exists, the region keeps its DOM order so the
           * "own office form leads the sheet" test still measures something
           * real, and `hidden` takes the content out of the accessibility tree
           * and out of find-in-page, so a closed sheet is genuinely closed and
           * not merely off-screen.
           *
           * NEVER `disabled` on this button. There is no state in which it
           * should be unreachable, and a disabled control drops out of the tab
           * order entirely.
           */}
          {/*
            ── Always open for BPLO; a disclosure for the five offices ──────

            This was a disclosure for everyone, and the file's own header warns
            that the sheet has moved three times and to read the reasoning
            before moving it a fourth. The fourth move removed the control
            outright, on the client's instruction of 16 September 2026, with
            the reason stated: BPLO's review IS reading the application, so the
            one thing the reviewer came to do was behind a button they had to
            press every time — and a control whose only sensible state is
            "open" is not a choice, it is a step.

            The fifth move is this one, and it does not undo the fourth. That
            reason is BPLO's and does not carry: a clearance officer came to
            decide ONE permit, and the business permit application under their
            sheet is context. On 17 September the client read its absence from
            the sanitary seat and asked for it back "for the other offices
            (except BPLO and super admin)". So the control exists exactly where
            its reason holds. See `foldsApplication`.

            The summary line comes back with it, for the same reason it was
            written: a collapsed region labelled "Show more" is a mystery box,
            and the officer who needs the barangay or the uploaded requirements
            has nothing telling them THIS is where those live. It was dropped
            when nothing was collapsed, because describing content already on
            screen is just a second heading — which is still why BPLO does not
            get it.
          */}
          {foldsApplication && (
            <div className="mt-4 border-t border-line pt-3">
              <button
                type="button"
                onClick={() => setSheetOpen((open) => !open)}
                aria-expanded={sheetOpen}
                aria-controls="application-as-filed"
                className="flex w-full items-center gap-3 rounded-lg border border-line bg-canvas px-4 py-2 text-left hover:border-royal/40 hover:bg-royal-tint focus:outline-none focus-visible:ring-2 focus-visible:ring-royal"
              >
                <span
                  className={`shrink-0 text-royal transition-transform ${sheetOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                >
                  <ChevronDownIcon size={18} />
                </span>
                <span className="min-w-0">
                  {/*
                    The accessible name says WHAT opens, not "Show more". A
                    screen-reader user tabbing this page hears one control per
                    section, and "Show more" is indistinguishable from every
                    other one.
                  */}
                  <span className="block text-sm font-bold text-ink">
                    {sheetOpen
                      ? 'Hide the business permit application'
                      : 'Show the business permit application'}
                  </span>
                  {/*
                    The summary under this label ("The applicant's own filing,
                    exactly as submitted — … Nothing in here is editable.") went
                    on 6 October 2026 with the page's other descriptions (Ken).
                    It was built by `filedSheetSummary`, removed with it.
                  */}
                </span>
              </button>
            </div>
          )}

          {/*
            `hidden` rather than unmounting, and gated so BPLO is never folded.

            `aria-controls` has to point at an element that exists; the region
            keeps its DOM order so the "own office form leads the sheet" test
            still measures something real; and `hidden` takes the content out
            of the accessibility tree and out of find-in-page, so a closed
            sheet is genuinely closed rather than merely off-screen.
          */}
          <div id="application-as-filed" hidden={foldsApplication && !sheetOpen}>
            {/*
             * Amendment from: — checklist items 82/84.
             *
             * Amendment filings only, and unlettered on purpose: on the paper
             * BPLO form this block sits in the header beside the application
             * type, not among the lettered sections, and renumbering A–E for
             * one of three filing types would make the sheet stop matching its
             * paper counterpart for the other two.
             *
             * An officer cannot review an amendment without it. Before this
             * existed the sheet said "Application for Amendment" and then
             * showed the business exactly as a new filing does, leaving the
             * reviewer to work out what had changed by comparing it to the
             * register themselves.
             */}
            {app.application_type === 'amendment' && (
              <section
                id="review-amendment-from"
                className="mt-4 rounded-lg border border-royal/30 bg-royal-tint px-4 py-2.5"
              >
                <h2 className="text-sm font-bold text-ink">Amendment From</h2>
                {app.amendments && app.amendments.summary.length > 0 ? (
                  <ul className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
                    {app.amendments.summary.map((kind) => (
                      <li key={kind} className="flex items-start gap-2 text-sm text-ink">
                        <span className="mt-0.5 font-bold text-royal" aria-hidden="true">
                          ✓
                        </span>
                        <span>{kind}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  /*
                   * Filings made before the wizard asked the question. Saying so
                   * is the honest reading: the applicant did not decline to
                   * answer, they were never asked, and an officer who treats a
                   * blank as "nothing is being amended" would reject a filing
                   * for the system's omission.
                   */
                  <p className="mt-2 text-sm text-ink-muted">
                    This filing predates the amendment question and does not record what is being
                    amended. Ask the applicant through Messages before deciding.
                  </p>
                )}
              </section>
            )}

            {/*
              Location & Zoning — FIRST, and its own section.

              Client, 27 September 2026: *"arrange the whole layout by
              ordering them by section. Zoning details should go first."*

              These were a sub-heading inside Business Information &
              Registration, which read as though they belonged to section A.
              They do not: the wizard asks them on their own step and asks it
              BEFORE section A, because where the business sits decides
              whether it may trade at all. This sheet now reads in the order
              the applicant answered.

              No letter. The paper runs A to C and has no zoning section, so a
              D would be a label the paper cannot back.
            */}
            <section id="review-location" className="mt-4">
              <h3 className="text-sm font-bold text-ink">Location &amp; Zoning</h3>
              {/*
                ── The trade first, as the form asks it ──────────────────

                ApplyWizard puts the line-of-business table at the head of
                Location & Zoning, before the address: the zoning conformity
                check "is a judgment about a NAMED TRADE and needs the trade
                beside it." It was at the foot of Section B until
                29 September 2026, four headings from the barangay it is
                judged against.

                The per-line "Capitalization" that stood beside it is gone: it
                is item B6, Capital Investment, a second time (the wizard
                stopped asking it per line on 16 September 2026).
              */}
              <SubHeading>Line of Business</SubHeading>
              {business.lines && business.lines.length > 0 ? (
                <div className={SHEET_GRID}>
                  {business.lines.map((line, i) => (
                    <div key={line.id ?? i} className="contents">
                      <Field
                        label={`Line of Business ${business.lines!.length > 1 ? i + 1 : ''}`.trim()}
                        // The applicant's own words first, then the class they
                        // were sorted into.
                        value={lineOfBusinessText(line)}
                        className="sm:col-start-1 lg:col-span-3"
                      />
                      {/*
                        Products / Services — the paper's own second column
                        of this table, and what CENRO reviews. A quarter, and
                        the line of business the rest: the client, 20 October
                        2026, "Products/Services DOES NOT need to be that long,
                        so shorten it and adjust the others." It was the other
                        way round, and the class name wrapped to two lines
                        beside a box holding three letters.
                      */}
                      <Field label="Products / Services" value={line.products_services ?? ''} />
                    </div>
                  ))}
                </div>
              ) : (
                <div className={SHEET_GRID}>
                  <Field
                    label="Line of Business"
                    value={app.permit_types.map((p) => p.name).join(', ')}
                  />
                </div>
              )}

              <SubHeading>Main Office Address</SubHeading>
              {/*
                ── The address beside its pin, not above it ──────────────────

                The form's order is kept — House and Street, then Block, Lot
                and Lot Area, then the barangay, the landmark below the map
                and the two emergency contacts — in a three-column grid, with
                the map beside it on a wide screen instead of a 320px block
                under it (19 October 2026, "the WHOLE FORM in just 2-3 page
                ups/downs"). On a narrower screen the map follows the
                address, as it did.

                The pin is the one fact here that can be CHECKED rather than
                read — the wizard refuses one outside Malabon or outside the
                barangay chosen — and CPDD rules the locational clearance from
                it, which is why it stays on the sheet at all. `readOnly`, not
                `lockedReason`: nothing is missing, so no scrim over the pin.
              */}
              <div className="grid items-start gap-x-6 gap-y-3 lg:grid-cols-[minmax(0,1fr)_16rem]">
                {/*
                  Six columns on a wide screen, each box as wide as its answer
                  (20 October 2026): House, Block, Lot and Lot Area are a few
                  characters and take one; Street and the landmark take three;
                  the rest two. Three rows where there were four.
                */}
                <div className="grid grid-cols-1 content-start gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-6">
                  {/*
                    The real columns first, `splitLine1` only as a fallback for
                    filings made before House and Street were asked apart
                    (16 September 2026). The edit gets the stored column, never
                    the regex's guess, which would write a guess into the record.
                  */}
                  <Field
                    label="House / Bldg No."
                    targets={['form:address']}
                    notes={[]}
                    value={address?.house_bldg_no || house}
                    edit={{ key: 'address.house_bldg_no', value: address?.house_bldg_no ?? '' }}
                  />
                  <Field
                    label="Street"
                    targets={['form:address']}
                    value={address?.street || street}
                    className="lg:col-span-3"
                    edit={{ key: 'address.street', value: address?.street ?? '' }}
                  />
                  <Field
                    label="Block"
                    targets={['form:address']}
                    notes={[]}
                    value={address?.block ?? ''}
                    edit={{ key: 'address.block' }}
                  />
                  <Field
                    label="Lot"
                    targets={['form:address']}
                    notes={[]}
                    value={address?.lot ?? ''}
                    edit={{ key: 'address.lot' }}
                  />
                  <Field
                    label="Lot Area (sq. m.)"
                    targets={['form:address']}
                    notes={[]}
                    value={address?.lot_area_sqm == null ? '' : String(address.lot_area_sqm)}
                    edit={{ key: 'address.lot_area_sqm' }}
                  />
                  {/* The answer the zoning turns on: a choice from the city's own table. */}
                  <Field
                    label="Barangay"
                    targets={['form:barangay']}
                    value={address?.barangay?.name ?? ''}
                    className="lg:col-span-2"
                    edit={{
                      key: 'address.barangay_id',
                      value: address?.barangay?.id == null ? '' : String(address.barangay.id),
                      control: {
                        kind: 'select',
                        /*
                          The filing's own barangay while the list is still in
                          flight, so the control never shows an empty row where
                          the record has an answer.
                        */
                        options:
                          (barangaysRef.data ?? []).length > 0
                            ? (barangaysRef.data ?? []).map((b) => ({
                                value: String(b.id),
                                label: b.name,
                              }))
                            : address?.barangay?.id == null
                              ? []
                              : [
                                  {
                                    value: String(address.barangay.id),
                                    label: address.barangay.name ?? '',
                                  },
                                ],
                      },
                    }}
                  />
                  {/*
                    The landmark is `address.line2` — how to FIND the premises,
                    which the inspector needs. The wizard asks it below the map.
                  */}
                  <Field
                    label="Locational Group / Landmark"
                    targets={['form:address']}
                    notes={[]}
                    value={address?.line2 ?? ''}
                    className="lg:col-span-3"
                    edit={{ key: 'address.line2' }}
                  />
                  {/*
                    Not the form's questions: every address licensed here is in
                    Malabon, which has one postal code, so these are record
                    fields the API fills. One line rather than three boxes.
                  */}
                  <Field
                    label="City / Province / Postal Code"
                    value={[
                      address?.city ?? 'Malabon City',
                      address?.province ?? 'Metro Manila',
                      address?.postal_code ?? '',
                    ]
                      .filter(Boolean)
                      .join(', ')}
                    className="lg:col-span-2"
                  />
                  <Field
                    label="Emergency Contact Person"
                    targets={['form:emergency_contact_name']}
                    value={business.emergency_contact_name ?? ''}
                    className="lg:col-span-2"
                    edit={{ key: 'emergency_contact_name' }}
                  />
                  <Field
                    label="Emergency Contact Number"
                    targets={['form:emergency_contact_number']}
                    value={business.emergency_contact_number ?? ''}
                    className="lg:col-span-2"
                    edit={{ key: 'emergency_contact_number' }}
                  />
                </div>
                {address?.latitude != null && address?.longitude != null ? (
                  /*
                    `isolate` keeps Leaflet's own z-indexes (panes 400, controls
                    1000) inside the map, so it scrolls UNDER the sticky bar
                    (z-15) instead of drawing over it.
                  */
                  <div className="isolate min-w-0">
                    <MapPicker
                      latitude={address.latitude}
                      longitude={address.longitude}
                      highlightBarangay={address.barangay?.name ?? null}
                      readOnly
                      height={190}
                    />
                    <p className="mt-1 text-xs text-ink-muted">
                      Pin{' '}
                      <span className="tnum font-medium text-ink">
                        {address.latitude.toFixed(6)}, {address.longitude.toFixed(6)}
                      </span>
                    </p>
                  </div>
                ) : (
                  /*
                    Said rather than left blank: a filing with no pin predates
                    the map, and an empty space reads as a map that failed.
                  */
                  <p className="self-start rounded-lg border border-line bg-shell px-3 py-2 text-sm text-ink-secondary">
                    No map pin was recorded on this filing.
                  </p>
                )}
              </div>
            </section>

            {/* A — Business Information & Registration */}
            <section id="review-a" className="mt-5">
              <SectionHeading letter="A">Business Information &amp; Registration</SectionHeading>
              {/*
                ── The APPLICATION FORM's order, 1 to 17 with no gaps ───────

                The wizard's numbering, not the paper's (client, 29 September
                2026): "Fix item 2" has to mean one field across the Return
                picker, the applicant's correction card and this sheet.

                The form's five rows are kept — 1–2, 3–5, 6–9, 10–13, 14–17 —
                with `sm:col-start-1` on the field that opens each, in the
                four-column grid of the owner's own section A.

                Radio questions (Form of Organization, Gender) read as their
                answer in View; in Edit, an answer this seat may correct
                becomes the chips the applicant was given (client,
                30 September 2026), and one it may not shows a lock.
              */}
              <div className={SHEET_GRID_12}>
                <Field
                  label="1. Form of Organization"
                  className={SPAN.md}
                  targets={['form:registration_type']}
                  value={business.registration_type ? humanizeKey(business.registration_type) : ''}
                  edit={{
                    key: 'registration_type',
                    value: business.registration_type ?? '',
                    control: { kind: 'radio', options: ORGANIZATION_FORMS },
                  }}
                />
                {/*
                  The agency, not a slash-list: a cooperative is asked for its
                  CDA number. Named off the BUFFER, so switching item 1 renames
                  this box exactly as the applicant would see it renamed.
                */}
                <Field
                  label={`2. ${registrationNumberLabel(
                    fieldEdits.registration_type ?? business.registration_type ?? '',
                  )}`}
                  className={SPAN.md}
                  targets={['form:registration_number']}
                  value={business.registration_number ?? ''}
                  edit={{ key: 'registration_number' }}
                />
                <Field
                  label="3. Tax Identification Number (TIN)"
                  targets={['form:tin']}
                  value={business.tin ?? ''}
                  className={SPAN.md}
                  edit={{ key: 'tin' }}
                />
                <Field
                  label="4. Business Name"
                  className={SPAN.md}
                  targets={['form:name']}
                  value={business.name ?? ''}
                  edit={{ key: 'name' }}
                />
                <Field
                  label="5. Trade Name / Franchise"
                  className={SPAN.lg}
                  targets={['form:trade_name']}
                  value={business.trade_name ?? ''}
                  edit={{ key: 'trade_name' }}
                />
                {/*
                  Items 6 to 9 had columns and no input until the paper forms
                  were transcribed, so older filings read "—": nobody was asked.
                */}
                <Field
                  label="6. Telephone (Landline)"
                  targets={['form:telephone']}
                  value={business.address?.telephone ?? ''}
                  className={SPAN.sm}
                  edit={{ key: 'address.telephone' }}
                />
                <Field
                  label="7. Mobile Number"
                  className={SPAN.sm}
                  targets={['form:mobile_number']}
                  value={business.address?.mobile_number ?? ''}
                  edit={{ key: 'address.mobile_number' }}
                />
                <Field
                  label="8. E-mail Address"
                  className={SPAN.lg}
                  targets={['form:email']}
                  value={business.address?.email ?? ''}
                  edit={{ key: 'address.email' }}
                />
                <Field
                  label="9. Website Address"
                  className={SPAN.md}
                  targets={['form:website']}
                  value={business.address?.website ?? ''}
                  edit={{ key: 'address.website' }}
                />
                {/* Items 10 to 13 — four answers, because the form asks four. */}
                <Field
                  label="10. Surname"
                  targets={['form:owner_surname']}
                  value={business.owner?.surname ?? ''}
                  className={SPAN.md}
                  edit={{ key: 'owner.surname' }}
                />
                <Field
                  label="11. Given Name"
                  className={SPAN.md}
                  targets={['form:owner_given_name']}
                  value={business.owner?.given_name ?? ''}
                  edit={{ key: 'owner.given_name' }}
                />
                <Field
                  label="12. Middle Name"
                  className={SPAN.sm}
                  targets={['form:owner_middle_name']}
                  value={business.owner?.middle_name ?? ''}
                  edit={{ key: 'owner.middle_name' }}
                />
                <Field
                  label="13. Suffix"
                  className={SPAN.xs}
                  targets={['form:owner_suffix']}
                  value={business.owner?.suffix ?? ''}
                  edit={{ key: 'owner.suffix' }}
                />
                {/* The word, not the code: the column holds 'M'. */}
                <Field
                  label="14. Gender"
                  targets={['form:owner_gender']}
                  value={genderLabel(business.owner?.gender)}
                  className={SPAN.sm}
                  edit={{
                    key: 'owner.gender',
                    value: business.owner?.gender ?? '',
                    control: { kind: 'radio', options: GENDERS },
                  }}
                />
                {/*
                  ── The officer box ──────────────────────────────────────

                  15 to 17 are about the PRESIDENT OR OFFICER IN CHARGE, a
                  different person from the owner in 10 to 13. The form boxes
                  them; here a rule down their left edge does the same job in
                  no extra height, so seven name-ish answers do not read as one
                  person's.
                */}
                <div className="grid gap-x-4 gap-y-2 border-l-2 border-line pl-3 sm:col-span-2 sm:grid-cols-2 lg:col-span-10 lg:grid-cols-10">
                  <Field
                    label="15. Name of President / Officer in Charge"
                    className={"lg:col-span-4"}
                    targets={['form:president_officer_name']}
                    value={business.president_officer_name ?? ''}
                    edit={{ key: 'president_officer_name' }}
                  />
                  <Field
                    label="16. Citizenship (of President/OIC)"
                    className={"lg:col-span-3"}
                    targets={['form:citizenship']}
                    value={business.citizenship ?? ''}
                    edit={{ key: 'citizenship' }}
                  />
                  <Field
                    label="17. Capital Participation (% Filipino)"
                    className={"lg:col-span-3"}
                    targets={['form:capital_participation']}
                    value={
                      business.capital_participation_filipino == null
                        ? ''
                        : `${business.capital_participation_filipino}%`
                    }
                    /* The number, not "60%": the per cent sign is the sheet's. */
                    edit={{
                      key: 'capital_participation_filipino',
                      value:
                        business.capital_participation_filipino == null
                          ? ''
                          : String(business.capital_participation_filipino),
                    }}
                  />
                </div>
              </div>
            </section>

            {/*
              B — Business Operation: what the business does, out of what
              premises, on what terms. Items 1 to 4 come from the fee profile
              (`feeProfileFacts`, already labelled with the paper's numbers and
              sorted by `orderedFeeFacts`), 5 to 8 from the business record —
              one grid, so the numbers ascend.
            */}
            <section id="review-b" className="mt-5">
              <SectionHeading letter="B">Business Operation</SectionHeading>
              <div className={SHEET_GRID_12}>
                {/* Items 1-4 are counts and an area: a sixth each, a third for a grouped item. */}
                {compactFeeFacts(orderedFeeFacts).map((fact) => (
                  <Field
                    key={fact.label}
                    label={fact.label}
                    value={fact.value}
                    // A grouped item ("4 total, 2 male, 2 female") reads longer than a lone count.
                    className={fact.value.length > 12 ? SPAN.lg : SPAN.sm}
                  />
                ))}
                {/*
                  Item 5: a six-option radiogroup on the form, its answer in
                  words here. In Edit it becomes the chips again (full row).
                */}
                <Field
                  label="5. Economic Organization"
                  className={SPAN.md}
                  value={
                    business.economic_organization
                      ? business.economic_organization === 'others'
                        ? `Others — ${business.economic_organization_others || 'unspecified'}`
                        : humanizeKey(business.economic_organization)
                      : ''
                  }
                  edit={{
                    key: 'economic_organization',
                    value: business.economic_organization ?? '',
                    control: { kind: 'radio', options: ECONOMIC_ORGANIZATIONS },
                  }}
                />
                {/*
                  "Others" asks a second question, in a box that appears with
                  the choice — read off the BUFFER so it appears at once.
                */}
                {editing
                  && (fieldEdits.economic_organization
                    ?? business.economic_organization) === 'others' && (
                  <Field
                    label="Others — say what it is"
                    className={SPAN.lg}
                    value={business.economic_organization_others ?? ''}
                    edit={{ key: 'economic_organization_others' }}
                  />
                )}
                {/*
                  Item B6 — one figure for the whole business, as the paper
                  asks. A renewal is assessed on gross sales instead.
                */}
                <Field
                  label="6. Capital Investment"
                  className={SPAN.sm}
                  targets={['form:capital_investment']}
                  value={
                    business.capital_investment == null || business.capital_investment === ''
                      ? ''
                      : formatMoney(Number(business.capital_investment))
                  }
                  edit={{
                    key: 'capital_investment',
                    value:
                      business.capital_investment == null
                        ? ''
                        : String(business.capital_investment),
                  }}
                />
                {/*
                  KNOWN LIMIT: `has_tax_incentives` is NOT NULL default false,
                  so a business registered before the wizard asked reads "No"
                  because nobody put the question. Ask through Messages before
                  acting on a "No" from an older filing.
                */}
                <Field
                  label="7. Tax Incentives from a Government Entity"
                  className={SPAN.md}
                  targets={['form:has_tax_incentives']}
                  value={
                    business.has_tax_incentives == null
                      ? ''
                      : business.has_tax_incentives
                        ? 'Yes — certificate required'
                        : 'No'
                  }
                  edit={{
                    key: 'has_tax_incentives',
                    /* Blank when the record is blank, so no chip is lit. */
                    value:
                      business.has_tax_incentives == null
                        ? ''
                        : business.has_tax_incentives
                          ? '1'
                          : '0',
                    control: { kind: 'radio', options: YES_NO },
                  }}
                />
                {/*
                  Item 8, with the rent in the same line when the record holds
                  one ("Yes — ₱5,000.00/month"): the lessor block the wizard
                  stopped asking on 16 September 2026 is not drawn, but a
                  monthly rental an older filing recorded is still the answer's
                  other half.
                */}
                <Field
                  label="8. Do you pay rent for occupying a place of business?"
                  className={SPAN.lg}
                  targets={['form:is_rented']}
                  value={
                    business.is_rented == null
                      ? ''
                      : business.is_rented
                        ? business.monthly_rental
                          ? `Yes — ${formatMoney(Number(business.monthly_rental))}/month`
                          : 'Yes'
                        : 'No'
                  }
                  edit={{
                    key: 'is_rented',
                    value: business.is_rented == null ? '' : business.is_rented ? '1' : '0',
                    control: { kind: 'radio', options: YES_NO },
                  }}
                />
                {/*
                  MCG-BPLO-FO-002's own box, a renewal's alone. Recorded, not
                  acted on: the Tax Order bills the full year whatever this says.
                */}
                {app.application_type === 'renewal' && (
                  <Field
                    label="Mode of Payment"
                    value={
                      {
                        annual: 'Annually',
                        semi_annual: 'Semi-Annually',
                        quarterly: 'Quarterly',
                      }[app.payment_mode ?? 'annual'] ?? ''
                    }
                  />
                )}
              </div>

              {/*
                ── What the paper does not ask, after everything it does ────────

                The tax class, the gross sales per line and the activities that
                carry a fee of their own: not on MCG-BPLO-FO-001, needed to work
                out what is owed. Marked as ours, as the applicant's Business
                Operation step marks them.
              */}
              {(feeLines.length > 0 || feeFlags.length > 0) && (
                <div className="mt-3 border-t border-line pt-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-wide text-ink-secondary">
                    Not on the paper form — worked out for the assessment
                  </h3>
                  <div className={`mt-1.5 ${SHEET_GRID}`}>
                    {feeLines.map((line, i) => (
                      <div key={i} className="contents">
                        <Field
                          label={`Taxed as ${feeLines.length > 1 ? i + 1 : ''}`.trim()}
                          value={humanizeKey(line.category ?? '')}
                          className="sm:col-start-1"
                        />
                        {/*
                          Named for its SCOPE: the Revenue Code taxes each trade
                          on its own turnover, and Section B's Gross Sales box is
                          the whole business's.
                        */}
                        <Field
                          label="Gross Sales — this line"
                          value={line.gross_sales == null ? '' : formatMoney(line.gross_sales)}
                        />
                      </div>
                    ))}
                    {feeFlags.length > 0 && (
                      <Field
                        label="Which of these apply to the business"
                        value={feeFlags.map((flag) => humanizeKey(flag)).join(', ')}
                        className="sm:col-span-2"
                      />
                    )}
                    {/*
                      The area the signage fee is priced on (Sec. 3Z.01(1)),
                      printed as the business area is. Absent on a filing
                      ticked before the wizard asked it, which bills no
                      signage line; nothing is drawn for one.
                    */}
                    {feeFlags.includes('has_signage') && feeProfile?.sign_billboard_sqm != null && (
                      <Field
                        label={OPERATION_LABELS.sign_billboard_sqm}
                        value={`${feeProfile.sign_billboard_sqm} sqm`}
                      />
                    )}
                  </div>
                </div>
              )}
            </section>

            {/* C — Documentary requirements */}
            <section id="review-c" className="mt-5">
              <SectionHeading letter="C">Documentary Requirements</SectionHeading>
              {app.documents.length === 0 ? (
                <p className="rounded-lg border border-line px-4 py-2 text-sm text-ink-muted">
                  No documents were uploaded with this application.
                </p>
              ) : (
                /*
                  Only what the requirement list still asks for, in the order
                  the applicant was asked (an "Also uploaded" block was taken
                  out on 16 September 2026). Drawn once the list has arrived,
                  so retired rows are never shown and then taken away.

                  A compact list (19 October 2026): name, status, view and
                  download, and — where this seat may return the filing — a
                  Return that opens the composer with that requirement ticked.
                */
                <ul className={DOCUMENT_LIST}>
                  {permitTypesRef.loading
                    ? [0, 1, 2].map((i) => <Skeleton key={i} className="my-1.5 h-6 rounded" />)
                    : requirementGroups.map((group) => (
                        <DocumentRow
                          key={group.code}
                          group={group}
                          onReturn={
                            editing && mayReturn && canReject
                              ? () => {
                                  setReturnPreset([group.code])
                                  setPopup('return')
                                }
                              : undefined
                          }
                        />
                      ))}
                </ul>
              )}
            </section>
            {/*
             * Section D is GONE, and the sheet still runs A, B, C, E.
             *
             * It rendered "Other Offices' Form Answers" — every questionnaire on
             * the filing that was not the reader's own. For the five clearance
             * offices the server had already emptied it (checklist item 111, the
             * `owner_birthday` leak), which left a permanent heading over a
             * permanent apology, and the client asked for that much back then:
             * "can you remove this part since this is highly unnecessary." It
             * survived as a conditional because BPLO and the super admin were
             * still sent every sheet and that was called coordination.
             *
             * The client has now ruled on the remaining seat too — "The
             * initial-approval view already shows answers for the other offices'
             * forms. Remove them" (issue #95) — so there is no reader left for
             * whom this section has contents, and a section with no reader is
             * deletion rather than another conditional.
             *
             * The letter is not reused and A–E are NOT renumbered: the screen is
             * a rendering of the paper BPLO form (MCG-BPLO-FO-001) and every
             * section reference spoken aloud in the office is to that paper. A
             * gap is cheaper than four wrong letters.
             *
             * What would bring it back: the client asking BPLO to read another
             * office's questionnaire again. It is `otherOfficeForms` in the
             * history — the same filter as the lead panel with `!==` for `===` —
             * and the payload still carries the rows to fill it.
             */}

            {/*
            ── Section E is gone: the paper has no "Fee Declaration" ──────────

            It was ours, lettered E as though it were part of the form, and it
            held section B's own items 1, 2, 3 and 6 over again plus the
            business structure from section A item 10. One sheet asking the
            same questions under two letters, and the client caught it on
            16 September 2026.

            Its contents are not lost, they are placed:

              items 1-4          → the head of section B, where the paper asks
              item 6             → section B beside items 5, 7 and 8
              business structure → section A item 10, where it was already
              tax class, gross
              sales, flags       → the block below, marked as ours

            Sections C and D keep their letters. Renumbering A-E to close the
            gap would make every section reference in the offices wrong, and
            the letters are the paper's, not a count of what we draw.
          */}

            {/*
              The consent note is not drawn here any more (client, 1 October
              2026). It reported a fact the officer cannot act on: consent is
              required to submit, so EVERY filing that reaches this sheet has
              it, and a green panel that is always green on every filing tells
              a reader nothing and costs a block of the screen they scroll
              past.

              Only the DISPLAY goes. `data_privacy_consent` and the submission
              timestamp stay on the record — see the picker in that
              conversation: the tick is the lawful basis for processing the
              applicant's personal data under RA 10173, and a controller that
              cannot show consent was given has no answer if it is ever asked.
            */}

            {/*
              ── The signature block is GONE, and that is the point ─────────

              The paper (p72) prints two signature boxes, and this drew them:
              the applicant's ACCOUNT NAME set in italic serif, in royal, in a
              bordered box captioned "Signature of Applicant / Owner over
              Printed Name". Nobody ever signed anything. BizTrack does not
              collect a signature, and the client confirmed on 1 October 2026
              that it will not — identity is established from the uploaded
              documents instead.

              So the officer deciding the filing was shown a typeset name
              dressed as handwriting, under a caption asserting it was a
              signature. This codebase already has the rule, two screens
              away: PermitDetailPage leaves the Mayor's and the OIC's lines
              EMPTY because "a name written here in code would be a forgery
              that keeps printing after the officeholder has moved on". The
              same objection applies to the applicant's.

              Removed rather than blanked. Blank lines are right on the
              PERMIT, which is a document someone signs in ink; this is a
              screen for reading a filing, and an empty box captioned
              "Signature" on a system that collects none reads as something
              broken or not yet done.

              What the applicant actually did is recorded directly above and
              stays: the Data Privacy Consent, with the timestamp it was
              given at. That is the real act, and it is the one worth showing.
            */}

            {/* ── End of the applicant's filed sheet (#application-as-filed) ──── */}
          </div>

          {/*
            ── The second bar: the Tax Order of Payment ────────────────────────

            Directly under the first, so the two read as one pair of "context
            you can ask for" rather than as a control and an unrelated block.
            Office seats only — BPLO's copy is in FOR OFFICE USE ONLY below,
            where the paper puts it. See `taxOrderBlock`.

            Rendered only when there IS an assessment. An empty disclosure
            promising a Tax Order of Payment on a filing that has none — every
            filing before BPLO's first approval — is a control that opens onto
            nothing, which is worse than no control.
          */}
          {foldsApplication &&
            taxOrderFold(
              'flex w-full items-center gap-3 rounded-lg border border-line bg-canvas px-4 py-2 text-left hover:border-royal/40 hover:bg-royal-tint focus:outline-none focus-visible:ring-2 focus-visible:ring-royal',
            )}

          {/*
           * FOR OFFICE USE ONLY (p72/p76).
           *
           * `id` + `tabIndex` are the destination of the Edit-mode banner's
           * anchor (SEP-7). `tabIndex={-1}` is what lets the browser move
           * FOCUS here and not merely the viewport — without it a keyboard user
           * following the link keeps their focus 1,200 lines up and tabs from
           * there. `scroll-mt-6` keeps the heading off the very top edge.
           */}
          {/*
            Hidden in View since 20 October 2026. Client, of the read-only
            panel: "remove this part", then "I told you to remove this
            already." Its read-outs repeat the record — the account number is
            in the header, the PSIC code on the line of business — so it shows
            only in Edit, where an office fills in its remarks and issuance
            dates. `hidden`, not unmounted, so a half-typed entry survives a
            switch back to View.
          */}
          <div
            id="for-office-use"
            tabIndex={-1}
            hidden={!editing}
            className="mt-5 rounded-lg border border-officeuse-border bg-officeuse px-4 py-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-royal"
          >
            <p className="text-[11px] font-bold uppercase tracking-wide text-amber-800">
              ✎ For Office Use Only {editing ? '· You are editing this panel' : '· Read only'}
            </p>
            {/*
             * This used to promise that "each field saves with its own button".
             * Evaluator Remarks has no button and never did (SEP-6), so for a
             * sanitary officer with no occupancy sheet the
             * sentence described a panel containing ZERO save buttons while
             * pointing at the only field in it.
             */}
            {/*
              Nothing at all in read-only mode. It said "Switch the mode at the
              top of the page to Edit to fill these in" — under a heading
              reading FOR OFFICE USE ONLY · READ ONLY, about a Mode control at
              the top of this page whose two options are Read only and Edit.

              The editing branches stay. They say which fields save with their
              own button and which ride along with the decision taken at the
              top, which is written nowhere else and is the thing an officer
              gets wrong.
            */}

            <p className="mt-2 text-[11px] font-bold uppercase tracking-wide text-amber-800">
              Taken from the record
            </p>
            <div className={`mt-1 ${SHEET_GRID}`}>
              {officeRecord.map((entry) => (
                <OfficeReadout key={entry.label} label={entry.label} value={entry.value} />
              ))}
            </div>

            <p className="mt-3 text-[11px] font-bold uppercase tracking-wide text-amber-800">
              Yours to fill in
            </p>
            <div className={`mt-1 ${SHEET_GRID}`}>
              {/*
                Read-only for every reader on every filing: the figure is the
                server's — the computed Tax Order of Payment, or an amendment's
                fixed fee — and never typed here (Ken, 6 October 2026).
              */}
              <OfficeReadout
                label="Assessed Fee (Php)"
                value={assessedFee !== null ? formatMoney(assessedFee) : ''}
              />
              {editing ? (
                <label className="block sm:col-span-2 lg:col-span-3">
                  <FieldLabel>Evaluator Remarks</FieldLabel>
                  <input
                    className={officeInput}
                    value={remarks}
                    placeholder="Notes for this application"
                    onChange={(e) => setRemarks(e.target.value)}
                  />
                  {/*
                   * SEP-6, decided rather than left ambiguous: the remark is
                   * CARRIED THROUGH, not dropped.
                   *
                   * It used to promise it was "sent with the application when
                   * you approve or return it", and only approve was true.
                   * Return and Reject both go through `sendRemark`, which sends
                   * the RemarkPopup's own textarea and never looked at this
                   * state at all — so an officer who typed "Water potability
                   * certificate is expired" here and pressed Return had it
                   * silently discarded and was then asked to write the reason
                   * again from scratch.
                   *
                   * Carrying it through beat withdrawing the field, because the
                   * withdrawal loses real work: this is where an officer writes
                   * the finding while reading the sheet, and the popup is
                   * opened afterwards from the header. Both endpoints take
                   * exactly one remarks slot, so the honest shape is to seed
                   * the popup from this box and let the officer edit it before
                   * confirming — nothing is sent behind their back, and nothing
                   * they typed is thrown away.
                   */}
                </label>
              ) : (
                <OfficeReadout label="Evaluator Remarks" value={data.remarks ?? ''} />
              )}
            </div>

            {/*
             * ── RA 11032 processing category ──────────────────────────────
             *
             * The client: "In the average processing time, since it
             * categorizes applications into simple, complex, and highly
             * technical, allow all office admins to set the application
             * category during their edit mode when trying to approve the
             * application."
             *
             * It sits in FOR OFFICE USE ONLY, and it belongs here rather than
             * anywhere else on this 2,000-line sheet for one reason: this
             * panel is the boundary between what the applicant declared and
             * what the office decides. Sections A–E above are the applicant's
             * sworn declaration and are locked in both modes; the tier is not
             * theirs to state and never was — it is the LGU's classification
             * of their filing, so it goes on the office's side of that line,
             * beside the assessed fee and the issuance dates.
             *
             * Every reviewing office gets it, not just BPLO, exactly as asked.
             * The API agrees by construction: the route sits behind
             * `application.review`, which all seven offices hold and no
             * applicant does, and which office may set it on which filing is
             * AssignmentController::authorizeDepartment's usual decision.
             *
             * ── Three things here are load-bearing ────────────────────────
             *
             * 1. The OPTIONS come off the payload. The three tiers and their
             *    day counts are RA 11032 itself; a hard-coded list here could
             *    drift into offering a fourth tier or mislabelling a deadline,
             *    which would be a compliance defect wearing a typo's clothes.
             * 2. The PROVENANCE is stated before the control, not after it.
             *    Every tier in the register was assigned by a rule this
             *    project invented and BPLO never approved, so "Simple" on
             *    screen is a guess until a person says otherwise. An officer
             *    must be able to see which of the two they are looking at.
             * 3. The DEADLINE consequence is stated in the same breath.
             *    Changing the tier re-counts `deadline_at` from the filing
             *    date, which can put a filing immediately past its deadline —
             *    that is the honest arithmetic, and it must not be a surprise
             *    discovered in the queue the next morning.
             *
             * `aria-disabled` on Save, never `disabled`: a control dropped out
             * of the tab order takes the sentence explaining WHY it is shut
             * with it, and that sentence is the whole point.
             */}
            {/*
              The RA 11032 · Deadline block ("Decide by") went on 20 October
              2026 with every other Due on staff screens. Client: "remove this
              part".
            */}

            {/* Issuance dates: recorded here, never asked of the applicant. */}
            {issuedGroups.map((group) => (
              <div key={group.code} className="mt-3 border-t border-officeuse-border pt-2">
                <p className="text-[11px] font-bold uppercase tracking-wide text-amber-800">
                  {group.name} · Office Entries
                </p>
                {/* Only while editing: read-only, the heading above says it. */}
                {editing && (
                  <p className="mt-1 text-xs text-ink-secondary">
                    Recorded by your office. Applicants are not asked for these.
                  </p>
                )}
                <div className="mt-1 grid gap-x-6 gap-y-2 sm:grid-cols-2 sm:items-end lg:grid-cols-4">
                  {group.fields.map((field) =>
                    editing ? (
                      <label key={field.key} className="block">
                        <FieldLabel required={Boolean(field.printed)}>{field.label}</FieldLabel>
                        <input
                          type={field.kind === 'text' ? 'text' : 'date'}
                          max={field.kind === 'text' ? undefined : todayISO()}
                          maxLength={field.kind === 'text' ? 255 : undefined}
                          className={officeInput}
                          value={field.value}
                          onChange={(e) =>
                            setIssued((v) => ({
                              ...v,
                              [`${group.code}.${field.key}`]: e.target.value,
                            }))
                          }
                        />
                        {field.printed && !field.value && (
                          <span className="mt-1 block text-xs text-amber-800">
                            Not recorded yet. {field.printed} Record it before passing the visit.
                          </span>
                        )}
                      </label>
                    ) : (
                      <div key={field.key}>
                        <OfficeReadout
                          label={field.label}
                          value={field.value && field.kind !== 'text' ? formatDate(field.value) : field.value}
                        />
                        {field.printed && !field.value && (
                          <p className="mt-1 text-xs text-amber-800">
                            Not recorded yet. {field.printed} Edit the sheet to record it before passing the visit.
                          </p>
                        )}
                      </div>
                    ),
                  )}
                  {editing && (
                    <span className="flex items-center gap-2">
                      {/*
                       * Named after the sheet it saves. `issuedGroups` is one
                       * entry per issuance-date-bearing sheet the reader holds,
                       * so BPLO — which holds all of them — can have several of
                       * these on one filing, and a column of buttons all called
                       * "Save dates" is a list a screen-reader user cannot
                       * navigate. Same rule as the inspection cards and the
                       * document rows.
                       */}
                      <button
                        type="button"
                        aria-label={`Save the ${group.name} issuance dates`}
                        onClick={() => saveIssuedDates(group)}
                        disabled={issuedSavingCode !== null}
                        className="rounded-md bg-royal px-3 py-2 text-xs font-semibold text-white hover:bg-royal-hover disabled:opacity-60"
                      >
                        {issuedSavingCode === group.code ? 'Saving…' : 'Save dates'}
                      </button>
                    </span>
                  )}
                </div>
              </div>
            ))}
            {issuedNote && <p className="mt-2 text-xs font-medium text-s-green">{issuedNote}</p>}
          </div>

          {/*
            Itemized Tax Order of Payment (revenue-code assessment).

            BPLO's copy stays HERE, inside FOR OFFICE USE ONLY, because that
            is where the paper puts the assessment and BPLO is the office
            that raises it. WHERE it sits is the only difference between the
            seats now — it folds away for both, on the client's instruction
            of 27 September 2026. See `taxOrderFold`.
          */}
          {!foldsApplication &&
            taxOrderFold(
              'flex w-full items-center gap-3 rounded-lg border border-officeuse-border bg-white/70 px-4 py-3 text-left hover:border-royal/40 hover:bg-royal-tint focus:outline-none focus-visible:ring-2 focus-visible:ring-royal',
            )}

          {/* Assign officer (oic.assign) — v2. Editing only: it changes the file. */}
          {canAssign && editing && (
            <div className="mt-6 rounded-lg border border-royal/30 bg-royal-tint px-5 py-5">
              <p className="text-[11px] font-bold uppercase tracking-wide text-royal">
                Assign officer-in-charge
              </p>
              {deptOfficers.length === 0 ? (
                <p className="mt-2 text-sm text-ink-secondary">
                  No active officers found for {data.department.name}.
                </p>
              ) : (
                <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                  <label className="block">
                    <FieldLabel>Officer</FieldLabel>
                    <select
                      className={inputCls}
                      value={assignTarget}
                      onChange={(e) => setAssignTarget(e.target.value)}
                    >
                      <option value="">Select officer…</option>
                      {deptOfficers.map((o) => (
                        <option key={o.id} value={o.id}>
                          {[o.first_name, o.last_name].filter(Boolean).join(' ')}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <FieldLabel>Reason (optional)</FieldLabel>
                    <input
                      className={inputCls}
                      value={assignReason}
                      placeholder="e.g. load balancing"
                      onChange={(e) => setAssignReason(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={assignOfficer}
                    disabled={assignBusy || !assignTarget}
                    className="h-10 rounded-md bg-royal px-5 text-sm font-semibold text-white hover:bg-royal-hover disabled:opacity-60"
                  >
                    {assignBusy ? 'Assigning…' : 'Assign'}
                  </button>
                </div>
              )}
              {assignNote && <p className="mt-2 text-xs font-medium text-s-green">{assignNote}</p>}
            </div>
          )}

          {/*
           * "Return with remarks" used to live here, as a text link under the
           * office-use panel and nowhere else. It has moved into the header
           * beside Approve (item 80) rather than being repeated: two controls
           * firing the same decision from opposite ends of a 1,200-line sheet
           * is how it came to be missed in the first place.
           */}

          {/*
           * The Messages thread that closed this sheet is gone (Ken, 6 October
           * 2026), here and on the inspection view above. The conversation is
           * the Messages page's, which every office still has in the rail;
           * mounting <MessagesPanel applicationId={app.id} /> here again is
           * all it would take to bring it back.
           */}
        </div>

        {/* ── Floating remarks column (p56/p70) ── */}
        {/*
          Rendered only when it has something to show. It was `hidden lg:block`
          unconditionally, so it reserved its 288px on every wide screen
          including the common case — a filing just submitted, with no remarks
          and no popup — and the form sheet was squeezed to 760px of a 1072px
          page to make room for nothing.

          Empty, the column is simply not there and `flex-1` gives the sheet
          the whole width. The moment a remark exists or the reviewer opens the
          popup, it appears where it always did.
        */}
        {(popup || existingRemarks.length > 0) && (
          <aside
            className="sticky top-8 hidden w-72 shrink-0 space-y-4 lg:block"
            aria-label="Remarks"
          >
            {/* Return and Amend are both dialogs; only the refusals sit here. */}
            {popup && popup !== 'return' && popup !== 'amend' && (
              <RemarkPopup
                action={popup}
                officer={officerName}
                initialText={remarks}
                /*
                  A refusal points at rows too, since 30 September 2026. A
                  plain Reject (BPLO ending the filing) still names nothing —
                  it is about the application, not about a field.
                */
                targets={popup === 'reject_permit' ? returnTargets : []}
                submitting={busy}
                error={actionError}
                onCancel={() => setPopup(null)}
                onConfirm={sendRemark}
              />
            )}
            {existingRemarks.map((r) => (
              <RemarkBubble key={r.key} author={r.author} remark={r.remark} items={r.items} />
            ))}
          </aside>
        )}
      </div>

      {/*
       * Small-screen remark composer (the aside is hidden below lg).
       *
       * A second, independent instance rather than one moved by CSS, so it
       * carries its own textarea state — which is why `initialText` has to be
       * passed to both. Seeding only one of them would make the carried-through
       * remark (SEP-6) appear on a desktop and vanish on a phone.
       */}
      {popup && popup !== 'return' && popup !== 'amend' && (
        <div className="fixed inset-x-4 bottom-6 z-40 lg:hidden">
          <RemarkPopup
            action={popup}
            officer={officerName}
            initialText={remarks}
            targets={popup === 'reject_permit' ? returnTargets : []}
            submitting={busy}
            error={actionError}
            onCancel={() => setPopup(null)}
            onConfirm={sendRemark}
          />
        </div>
      )}

      {/*
        Return, as a dialog — and as ONE instance rather than the two the
        panel needs.

        The aside is hidden below `lg`, so the panel had to be rendered twice
        and every prop handed to both; a prop given to one of them was a
        control that existed on a desktop and not on a phone, which is a bug
        the note on `initialText` records having already happened. A dialog is
        the same overlay at every width, so there is one of it and nothing to
        keep in step.
      */}
      {/*
        Approve's confirmation. One sentence: a dialog nobody reads is a click
        with a step in front of it, and length is what stops it being read.

        `ProtoModal` owns the focus trap, the Escape key and the two footer
        buttons, the same as the remark composers — so this behaves like every
        other dialog on the page rather than being a third pattern.
      */}
      {confirmingApprove && (
        <ProtoModal
          title="Approve this application?"
          tone="green"
          onCancel={() => setConfirmingApprove(false)}
          confirmLabel={busy ? 'Approving…' : 'Yes, approve'}
          confirmDisabled={busy}
          onConfirm={() => {
            setConfirmingApprove(false)
            void approve()
          }}
        >
          <p className="text-sm text-ink-secondary">
            {ticksOtherPermits
              ? `Approve and ask the applicant to pay. After paying they apply for: ${tickedOtherPermits
                  .map((c) => c.label)
                  .join(', ')}.`
              : 'Confirm that you have reviewed all the details on this application. This cannot be undone.'}
          </p>
        </ProtoModal>
      )}
      {/*
        One composer for both acts. Return sends the filing back; Amend
        corrects what was asked of an applicant already holding it. Same
        question, same field picker, same notes — so the same control, with
        the endpoint chosen in `sendRemark`.
      */}
      {(popup === 'return' || popup === 'amend') && (
        <RemarkPopup
          chrome="modal"
          /* Its own heading and button; the two acts are not the same. */
          action={popup === 'amend' ? 'amend' : 'return'}
          officer={officerName}
          /*
            Amending opens on the remark already given, so an officer
            adding a field does not have to retype the sentence — and
            cannot accidentally replace it with a blank one, since the
            whole instruction is rewritten on every save.
          */
          initialText={popup === 'amend' ? (openReturnRemark ?? remarks) : remarks}
          targets={returnTargets}
          /*
            Amending opens on what was asked for; a fresh Return opens
            blank. The pointer survives a resubmission on purpose — so the
            officer can see what the last round was about — and seeding a
            NEW return from it would re-ask last round's questions.
          */
          initialPicked={popup === 'amend' ? openReturnTargets : returnPreset}
          initialNotes={popup === 'amend' ? openReturnNotes : {}}
          submitting={busy}
          error={actionError}
          onCancel={() => setPopup(null)}
          onConfirm={sendRemark}
        />
      )}
      {/*
        ── The confirmation the client asked for ─────────────────────────

        Not a formality. This writes over answers a citizen DECLARED, and
        the ordinary way to change one is to return the filing so the
        declarant changes it themselves. The dialog names each field it is
        about to overwrite and says the change is recorded against the
        officer, because both are true and an officer should be told the
        second one before they press it rather than after.
      */}
      {confirmFieldSave && (
        <ProtoModal
          title="Save changes to this filing?"
          confirmLabel={savingFields ? 'Saving…' : 'Save changes'}
          confirmDisabled={savingFields || !fieldEditsValid || fieldReason.trim() === ''}
          confirmDescribedBy={fieldReason.trim() === '' ? 'field-reason-why' : undefined}
          onCancel={() => setConfirmFieldSave(false)}
          onConfirm={() => void saveFields()}
        >
          <p className="text-sm text-ink-secondary">
            You are correcting {Object.keys(fieldEdits).length} answer
            {Object.keys(fieldEdits).length === 1 ? '' : 's'} the applicant submitted. The
            change and your reason are recorded against your account, and the applicant is
            told.
          </p>
          <ul className="mt-3 space-y-1.5">
            {Object.entries(fieldEdits).map(([key, value]) => (
              <li key={key} className="text-sm">
                <span className="font-semibold text-ink">{editFieldLabel(key)}</span>
                <span className="text-ink-muted"> → </span>
                <span className="text-ink">
                  {editFieldDisplay(key, value, barangaysRef.data ?? [])}
                </span>
              </li>
            ))}
          </ul>
          {/*
            Required: a clerical correction without a reason is refused by
            the server (OfficerEditRules), so it is asked here, before the
            press, rather than reported after it.
          */}
          <label className="mt-3 block">
            <span className="text-xs font-bold text-ink">
              Reason for the correction <span className="text-s-red">*</span>
            </span>
            <textarea
              value={fieldReason}
              onChange={(e) => setFieldReason(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="What was wrong"
              className="mt-1 w-full rounded-lg border border-input-border bg-input px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-royal"
            />
          </label>
          {fieldReason.trim() === '' && (
            <p id="field-reason-why" className="mt-1 text-xs text-ink-muted">
              Give a short reason to save.
            </p>
          )}
          {fieldSaveError !== null && (
            <p role="alert" className="mt-3 text-sm font-semibold text-s-red">
              {fieldSaveError}
            </p>
          )}
        </ProtoModal>
      )}
    </div>
    </ReturnRounds.Provider>
    </FieldCorrections.Provider>
    </FieldEdits.Provider>
  )
}
