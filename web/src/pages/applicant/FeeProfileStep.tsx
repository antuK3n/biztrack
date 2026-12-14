import { useState } from 'react'
import {
  FieldError,
  FieldLabel,
  OptionalTag,
  formCell,
  formGridCls,
  inputCls,
} from '../../components/ui/Proto'
import { OPERATION_LABELS } from './formLabels'
import type { ApplicationType, FeeProfile, FeeProfileLine } from '../../lib/types'
import { formatAmountInput, formatCountInput } from '../../lib/numberInput'

/*
 * The two number formatters live in lib/numberInput since 10 November 2026,
 * where the office sheets and the amendment step reach them too. Re-exported
 * so the wizard's existing imports from this file keep working.
 */
export { formatAmountInput, formatCountInput }

/*
 * "Business & Tax Profile" wizard step — the applicant-declared inputs the API
 * feeds into the Malabon Revenue Code calculator (fee_profile on the draft
 * application). One screen, grouped with FieldLabel sections; which groups
 * appear adapts to the requested permit types and the application type.
 */

export interface FeeCategoryDraft {
  /**
   * The Revenue Code class, as TYPED by the applicant.
   *
   * Empty for every ordinary filing since 16 September 2026: the class is
   * derived from the line of business server-side, in FeeCalculator::classify.
   * It stays on the draft for the one PSIC code that cannot classify itself —
   * 00000 "Other (not listed)", where the applicant typed their own trade —
   * and so that a draft saved while the question was still asked rehydrates
   * with the answer its applicant gave rather than losing it.
   */
  category: string
  gross_sales: string
  capitalization: string
  /**
   * Sec. 2J.02(c): dealers in ESSENTIAL commodities pay half the rate.
   *
   * The one classification question no industrial code can answer — PSIC
   * cannot tell rice from radios, and a sari-sari store is both at once.
   * Asked only for the 17 codes whose category_branch says so; the other 118
   * either carry the answer in their trade or have no half-rate form at all
   * (a contractor has no cheaper twin).
   */
  essentials: boolean
}

export interface FeeProfileDraft {
  /**
   * Item 72 — mirrored from the business's registration type rather than
   * asked here; see the Business Structure block in FeeProfileStep below.
   */
  business_structure: string
  /** Keyed by psic_code_id of the line of business declared in Location & Zoning. */
  categories: Record<number, FeeCategoryDraft>
  floor_area_sqm: string
  /** BPLO items A? / FSIC / OBO occupancy / CPDD locational all ask it. */
  storeys: string
  employees: string
  /** BPLO B2 (new) / B3 (renewal) and CENRO: the split inside `employees`. */
  male_employees: string
  female_employees: string
  employees_in_lgu: string
  delivery_vehicles_motorized: string
  delivery_vehicles_other: string
  occupancy_group: string
  construction_cost: string
  stall_count: string
  /**
   * "Signboard area (sq. m.)", asked under "Has a signboard or billboard" and
   * only while it is ticked. It is the basis `permit.sign_billboard` prices,
   * ₱25 per sq. m. or fraction (Revenue Code Sec. 3Z.01(1)); the tick alone
   * priced nothing, because the rule had no area to multiply (manuscript
   * TC013, 14 December 2026). Kept on the draft when the box is unticked, so
   * ticking it again brings the answer back; sent only while it is ticked.
   */
  sign_billboard_sqm: string
  flags: string[]
  no_gross_sales: boolean
}

export const EMPTY_FEE_PROFILE: FeeProfileDraft = {
  business_structure: '',
  categories: {},
  floor_area_sqm: '',
  storeys: '',
  employees: '',
  male_employees: '',
  female_employees: '',
  employees_in_lgu: '',
  delivery_vehicles_motorized: '',
  delivery_vehicles_other: '',
  occupancy_group: '',
  construction_cost: '',
  stall_count: '',
  sign_billboard_sqm: '',
  flags: [],
  no_gross_sales: false,
}

const STRUCTURES = [
  { value: 'sole_proprietorship', label: 'Sole Proprietorship' },
  { value: 'partnership', label: 'Partnership' },
  { value: 'corporation', label: 'Corporation' },
  { value: 'cooperative', label: 'Cooperative' },
]

/*
 * The common Revenue Code categories, each in the words a shop owner would
 * actually use for it.
 *
 * `slug` is what gets STORED and it is not cosmetic. FeeCalculator::matches()
 * (api/app/Services/FeeCalculator.php) does an `array_intersect` of a rule's
 * `business_category` against this exact string, and 35 of the 36 business-tax
 * rules turn on it. Store anything else and the line matches no rule: no
 * error, no warning, just a Tax Order of Payment that is quietly too small.
 * That is why the applicant used to be shown `tailor_dress_shop` — the slug
 * was the only thing safe to put in the box, so it was put in the box.
 *
 * `label` is what the applicant reads and is free to reword, subject to one
 * INVARIANT: normalizeCategory(label) === slug, for every row.
 *
 * That invariant is the whole fix. It is what lets the datalist offer the
 * LABEL as the option value — see the datalist in the render for the browser
 * evidence on why the `label` attribute could not be used instead — and still
 * end up storing the slug. e2e/apply-wizard.spec.ts asserts it over every row
 * here, so a new category whose label does not round-trip fails a test rather
 * than silently costing the city a business tax.
 */
const CATEGORIES: { slug: string; label: string }[] = [
  { slug: 'retailer', label: 'Retailer' },
  { slug: 'essential_retailer', label: 'Essential retailer' },
  { slug: 'wholesaler', label: 'Wholesaler' },
  { slug: 'carinderia', label: 'Carinderia' },
  { slug: 'restaurant', label: 'Restaurant' },
  { slug: 'cafe_cafeteria', label: 'Cafe / cafeteria' },
  { slug: 'fastfood_chain', label: 'Fastfood chain' },
  { slug: 'food_peddler', label: 'Food peddler' },
  { slug: 'manufacturer', label: 'Manufacturer' },
  { slug: 'small_scale_manufacturing', label: 'Small-scale manufacturing' },
  { slug: 'contractor', label: 'Contractor' },
  { slug: 'service_establishment', label: 'Service establishment' },
  { slug: 'franchise_holder', label: 'Franchise holder' },
  { slug: 'gasoline_station', label: 'Gasoline station' },
  { slug: 'water_refilling_station', label: 'Water refilling station' },
  { slug: 'internet_cafe', label: 'Internet cafe' },
  { slug: 'barber_shop', label: 'Barber shop' },
  { slug: 'tailor_dress_shop', label: 'Tailor / dress shop' },
  { slug: 'laundry_dry_cleaning', label: 'Laundry / dry cleaning' },
  { slug: 'vulcanizing_shop', label: 'Vulcanizing shop' },
  { slug: 'vehicle_repair_shop', label: 'Vehicle repair shop' },
  { slug: 'junkshop', label: 'Junkshop' },
  { slug: 'lessor', label: 'Lessor' },
  { slug: 'hotel', label: 'Hotel' },
  { slug: 'pawnshop', label: 'Pawnshop' },
  { slug: 'bank', label: 'Bank' },
  { slug: 'private_hospital', label: 'Private hospital' },
  { slug: 'medical_clinic', label: 'Medical clinic' },
  { slug: 'dental_clinic', label: 'Dental clinic' },
  { slug: 'printing_publication', label: 'Printing & publication' },
]

/** Exported for the test that holds the label→slug round-trip to account. */
export const FEE_CATEGORIES = CATEGORIES

const CATEGORY_LABEL_BY_SLUG = new Map(CATEGORIES.map((c) => [c.slug, c.label]))

/**
 * Human words in, the slug the fee engine matches on out.
 *
 * "Tailor / dress shop" → "tailor_dress_shop". The field is free text on
 * purpose — the Revenue Code has 273 categories against the 30 offered here,
 * and the reviewing officer checks what was typed — so this has to be kind to
 * an answer that is not on the list: "Sari-sari store" → "sari_sari_store" is
 * the right outcome, an empty box is not.
 *
 * Letters and digits are kept as letters and digits, hence \p{L}\p{N} rather
 * than [a-z0-9]: with the ASCII class "Piña" would come out "pi_a", which
 * throws away a letter the officer needs to read the answer back. Nothing in
 * the reference list is non-ASCII, so this only ever affects free text, where
 * preserving what was typed matters more than looking like the seeded slugs.
 */
/**
 * The declared categories whose fees are priced PER STALL.
 *
 * Every one of them is a `conditions.business_category` value on a seeded
 * FeeRule whose `basis` is `stall_count`: the mayor's-permit market and
 * fish-broker-market brackets, and garbage Schedule J's two public-market rows
 * and its private-market row. Five rules, all of them gated on the BUSINESS
 * permit.
 *
 * ── Why this moved here on 6 September 2026 ────────────────────────────────
 *
 * The stall count used to be asked whenever the applicant had selected the
 * MARKET permit type. That was always the wrong question and the removal of the
 * Market Clearance made it an impossible one: these five rules price a business
 * permit for someone who OPERATES a market, and operating a market is not the
 * same as holding a Market Clearance for a stall — the clearance was for the
 * tenant, these fees are for the landlord. Gating on the clearance meant a
 * market operator who never touched that card was billed a flat business permit
 * fee instead of one per stall, and a stall holder who did touch it was asked
 * how many stalls they ran.
 *
 * Asking off the declared category fixes both, and ties the question to the
 * only thing that actually consumes the answer. If no rule with
 * `basis: stall_count` survives a future revenue-code revision, this list and
 * the field it gates should go with them.
 */
export const STALL_PRICED_CATEGORIES = [
  'public_market_100_plus_stalls',
  'public_market_under_100_stalls',
  'private_market',
  'fish_broker_market',
]

/** Does any line of business declare a category that is priced per stall? */
export function needsStallCount(
  categories: Record<number, { category: string }>,
): boolean {
  return Object.values(categories).some((c) =>
    STALL_PRICED_CATEGORIES.includes(normalizeCategory(c.category ?? '')),
  )
}

export function normalizeCategory(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
}

/**
 * The other direction, for what the input SHOWS. A known slug reads back as
 * its label; anything else — a free-typed trade, or a draft saved before this
 * screen offered labels at all — reads back as itself with the underscores
 * opened out, because showing a reopened draft `sari_sari_store` would be the
 * bug this fix is about, one step removed.
 */
function categoryDisplayText(slug: string): string {
  if (!slug) return ''
  const known = CATEGORY_LABEL_BY_SLUG.get(slug)
  if (known) return known
  const words = slug.replace(/_+/g, ' ').trim()

  return words.charAt(0).toUpperCase() + words.slice(1)
}

/*
 * The twelve National Building Code occupancy groups were listed here, for a
 * select that no longer exists — see the note where Occupancy Details used to
 * be drawn. They are recoverable from git and from occupancy.json, which is
 * where the fee rules that read the group live; keeping an unused option list
 * next to a deleted field only invites someone to wire it back up without
 * finding out why it went.
 */

/** User-settable feature flags with one-line plain-language explanations. */
const BUSINESS_FLAGS: { value: string; label: string; hint: string }[] = [
  {
    value: 'sells_liquor',
    label: 'Sells or serves liquor',
    hint: 'Wine, beer, or spirits on the menu or the shelf. Adds the liquor license fee.',
  },
  {
    value: 'is_ambulant_vendor',
    label: 'Ambulant vendor or peddler',
    hint: 'You sell while moving around rather than from a fixed stall or store. Exempt from the zoning clearance fee.',
  },
  {
    value: 'sells_tobacco_retail',
    label: 'Sells tobacco at retail',
    hint: 'Cigarettes or tobacco sold per piece or pack to consumers.',
  },
  {
    value: 'sells_tobacco_wholesale',
    label: 'Sells tobacco at wholesale',
    hint: 'Tobacco products sold in bulk to resellers.',
  },
  {
    value: 'has_signage',
    label: 'Has a signboard or billboard',
    hint: 'Any sign displayed at the premises. Adds the signage fee.',
  },
  /*
   * "Stores flammable materials" is gone. It added nothing and could not:
   * its seven fire-code rules are each priced on a quantity no screen
   * collects — flammables_liters, film_units, celluloid_units, carbide_cases,
   * tar_kilos, coal_tons, other_combustibles_units — so ticking it moved the
   * total by exactly zero, measured against a filing holding all six
   * clearances. A question whose answer cannot reach a fee is a question that
   * only costs the applicant time. Removed 16 September 2026; if BFP wants
   * these fees, the quantities have to be asked for and that is its own
   * decision.
   *
   * Three requirement-only ticks (stores flammables, operates machinery,
   * operates a lumberyard) stood here for one day, 5 October 2026, to raise
   * Other Requirements; the client dropped them the same day: "safe to not
   * include this for less complexity." See OtherRequirementRules.
   */
  {
    value: 'employees_need_health_certificates',
    label: 'Staff need health certificates',
    hint: 'Employees handle food or personal-care services and need individual health cards.',
  },
  {
    value: 'is_bmbe',
    label: 'Registered BMBE',
    hint: 'Barangay Micro Business Enterprise, exempt from the local business tax.',
  },
  {
    value: 'is_cooperative',
    label: 'Registered cooperative',
    hint: 'CDA-registered cooperative, statutory tax exemptions apply.',
  },
]

/** "12,500.50" → 12500.5; blank/invalid → undefined. */
function toNumber(raw: string): number | undefined {
  const t = raw.replace(/[, ]/g, '').trim()
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

/**
 * The total headcount — the two halves added up, or blank until both are.
 *
 * Blank rather than a partial sum, deliberately. Showing "3" in the total
 * while the female box is still empty states a headcount the applicant has
 * not given, and they would have to notice it was wrong to correct it. An
 * empty total says plainly that the question is not answered yet.
 *
 * Used by the field, by the payload and by the rehydration of a saved
 * profile, so a draft written before this was derived comes back consistent
 * rather than carrying a stored total that disagrees with its own halves.
 */
function totalEmployees(male: string, female: string): string {
  const m = toInt(male)
  const f = toInt(female)
  if (m === undefined || f === undefined) return ''

  return String(m + f)
}

function toInt(raw: string): number | undefined {
  const n = toNumber(raw)
  return n === undefined ? undefined : Math.round(n)
}

/* ── Money & count inputs ───────────────────────────────────────────────── */

/*
 * Peso fields are read, not scanned: "1000000" and "10000000" look the same at
 * a glance and an applicant who mistypes a zero pays for it. So amounts group
 * as they are typed and are stripped back to a plain number on the way out
 * (toNumber above, which the API mirrors).
 */
export const MAX_PESOS = 10_000_000_000
export const MAX_COUNT = 100_000
const MAX_FLOOR_AREA = 1_000_000
/*
 * Mirrors the API's ceiling on `fee_profile.storeys` (1 to 200), so the wizard
 * cannot let through a number the save would then reject. Back with the
 * question itself on 10 November 2026; see the note where it is validated.
 */
const MAX_STOREYS = 200

/* `formatAmountInput` was here; it is in lib/numberInput, note and all. */

/**
 * "1,000" → "1,000.00", once the applicant has left the field.
 *
 * Client checklist item 12: "the auto comma is great, but it should also auto
 * decimal." A peso figure written without its centavos reads as an estimate,
 * and the applicant is about to see the same amount printed with two decimal
 * places on the Tax Order of Payment — the two should not disagree on sight.
 * Reopening a saved draft already shows "1,000.00" (`feeProfileToDraft`'s
 * `money`, which routes through the API's decimal columns), so before this the
 * figure changed shape between typing it and coming back to it.
 *
 * On blur and nowhere else. Padding on a keystroke appends ".00" as soon as the
 * first digit lands, and the caret goes with it — the applicant typing 1000.50
 * left to right gets 1.0005000. Blur is the one moment there is no caret to
 * fight.
 *
 * A value holding no digit is returned exactly as given, blanks included.
 * Turning an empty box into "0.00" would assert a capital investment nobody
 * declared, and saying a required amount is missing is `numericIssue`'s job,
 * not a formatter's.
 *
 * What is POSTed is unaffected: every reader strips the separators before
 * Number() — `toNumber` above, `plainAmount` in ApplyWizard — and the columns
 * behind these fields are decimal(15,2), so "1,000.00" stores as 1000.00.
 */
export function padAmountInput(raw: string): string {
  if (!/\d/.test(raw)) return raw
  const grouped = formatAmountInput(raw)
  const dot = grouped.indexOf('.')
  // ".5" groups to ".5", and a bare leading point is not an amount — say the 0.
  const whole = (dot === -1 ? grouped : grouped.slice(0, dot)) || '0'
  const fraction = dot === -1 ? '' : grouped.slice(dot + 1)

  return `${whole}.${fraction.padEnd(2, '0')}`
}

/* `formatCountInput` (whole numbers only) moved to lib/numberInput with it. */

/* ── Validation ─────────────────────────────────────────────────────────── */

/** One thing wrong on this step: `label` lists it, `message` says how to fix it. */
export interface FeeProfileIssue {
  key: string
  label: string
  message: string
}

interface NumericRule {
  key: string
  label: string
  value: string
  required: boolean
  blankMessage: string
  max: number
  maxMessage: string
  integer?: boolean
  /** Zero is a real answer for a headcount, never for capital or an area. */
  positive?: boolean
  zeroMessage?: string
}

function numericIssue(rule: NumericRule): FeeProfileIssue | null {
  const fail = (message: string) => ({ key: rule.key, label: rule.label, message })
  const raw = rule.value.trim()
  if (!raw) return rule.required ? fail(rule.blankMessage) : null

  const n = Number(raw.replace(/,/g, ''))
  if (!Number.isFinite(n)) return fail('Enter numbers only, without letters or symbols.')
  if (n < 0) return fail('Enter an amount of zero or more.')
  if (rule.integer && !Number.isInteger(n)) return fail('Enter a whole number.')
  if (rule.positive && n === 0) {
    return fail(rule.zeroMessage ?? 'Enter an amount greater than zero.')
  }
  if (n > rule.max) return fail(rule.maxMessage)

  return null
}

/**
 * Everything wrong on the Business & Tax Profile step. Blank required fields
 * and unusable values are one list on purpose: Next is blocked by both, and
 * the applicant should not have to discover the second kind after fixing the
 * first (tester checklist item 39).
 */
export function feeProfileIssues(
  draft: FeeProfileDraft,
  opts: {
    applicationType: ApplicationType
    permitCodes: string[]
    lines: { id: number; title: string; category?: string | null; categoryBranch?: string | null }[]
  },
): FeeProfileIssue[] {
  const issues: FeeProfileIssue[] = []
  const push = (issue: FeeProfileIssue | null) => {
    if (issue) issues.push(issue)
  }
  const isRenewal = opts.applicationType === 'renewal'
  const has = (code: string) => opts.permitCodes.includes(code)

  if (!draft.business_structure) {
    issues.push({
      key: 'business_structure',
      label: 'Business Structure',
      message: 'Choose how your business is registered.',
    })
  }

  for (const line of opts.lines) {
    const cat = draft.categories[line.id] ?? {
      category: '',
      gross_sales: '',
      capitalization: '',
      essentials: false,
    }
    /*
     * Only where the line of business cannot classify itself.
     *
     * This used to be demanded of every line, because the applicant did the
     * classifying. They do not any more — psic_codes.category carries the
     * Sec. 2J.02 class for 134 of the 135 codes — so requiring a typed answer
     * would block a filing on a question the screen no longer asks. The one
     * exception is 00000 "Other (not listed)", where the applicant typed their
     * own trade and there is nothing to derive from.
     */
    if (line.category == null && !cat.category.trim()) {
      issues.push({
        key: `line:${line.id}:category`,
        // Named as the field is named, or the "Still needed" line sends the
        // applicant looking for a "Category" the step no longer calls that.
        label: `Revenue Code category for ${line.title}`,
        // Cased as the applicant now sees it in the list. It said "for example
        // retailer" while the box offered `retailer`, so the two matched; with
        // the box offering "Retailer" a lower-case example would be the only
        // slug left on the screen.
        message: 'Choose or type the closest Revenue Code category, for example Retailer.',
      })
    }
    if (isRenewal && !draft.no_gross_sales) {
      push(
        numericIssue({
          key: `line:${line.id}:gross_sales`,
          label: `Gross sales for ${line.title}`,
          value: cat.gross_sales,
          required: true,
          blankMessage: 'Enter last year’s gross sales for this line, in pesos.',
          positive: true,
          zeroMessage: 'Tick “I have no gross sales to declare” below instead of entering zero.',
          max: MAX_PESOS,
          maxMessage: 'That is higher than this form accepts. Check the amount in pesos.',
        }),
      )
    }
    // A per-line capitalization check was here and went with the per-line
    // field. Capital Investment is one figure now, asked on Business Operation
    // and checked there — see `capitalInvestmentIssue` below.
  }

  if (has('BUSINESS')) {
    push(
      numericIssue({
        key: 'floor_area_sqm',
        /*
         * Named the way the FIELD names itself, which it was not: the control
         * has read "Business Area (sqm)" throughout and this said "Floor Area",
         * so an applicant sent here by the Review summary was hunting for a
         * heading the step does not have. The occupancy branch below keeps
         * "Floor Area" — that is what the OBO sheet calls it.
         */
        label: OPERATION_LABELS.floor_area_sqm,
        value: draft.floor_area_sqm,
        required: true,
        blankMessage: 'Enter the floor area of your premises in square metres.',
        positive: true,
        max: MAX_FLOOR_AREA,
        maxMessage: 'Enter the floor area in square metres, not square centimetres.',
      }),
    )
    /*
     * ── No. of Storeys, asked once and required (10 November 2026) ────────
     *
     * It went on 16 September 2026 because it priced nothing, and the CPDD,
     * BFP and OBO sheets then each asked it for themselves — three answers
     * to one question. Client: "ask once, lock everywhere". So it is asked
     * here, required of every filing carrying the Business Permit, and the
     * three sheets show it read-only (OfficeFormAnswers::fromBusinessPermit).
     */
    push(
      numericIssue({
        key: 'storeys',
        label: OPERATION_LABELS.storeys,
        value: draft.storeys,
        required: true,
        blankMessage: 'Enter the number of storeys.',
        integer: true,
        positive: true,
        zeroMessage: 'Enter 1 to 200 storeys.',
        max: MAX_STOREYS,
        maxMessage: 'Enter 1 to 200 storeys.',
      }),
    )
    /*
     * The total is derived from the two halves, so it cannot be blank while
     * they are filled and cannot be a non-integer at all — which is every
     * rule that used to be checked here except one. A ceiling still applies:
     * two halves under 100,000 each add up to as much as 199,998.
     */
    const derivedTotal = toInt(totalEmployees(draft.male_employees, draft.female_employees))
    if (derivedTotal !== undefined && derivedTotal > MAX_COUNT) {
      issues.push({
        key: 'male_employees',
        label: OPERATION_LABELS.employees,
        message: 'Enter a headcount below 100,000.',
      })
    }
    /*
     * ── B2 and B3 became REQUIRED on 9 September 2026 ──────────────────────
     *
     * They were optional under this file's standing rule — "none of the paper
     * forms marks any field required; every asterisk in this wizard is our own
     * judgement" — and the client reversed that after watching what it cost:
     * a filing reached CENRO with `employees: 3` and no split at all, so the
     * CENRO sheet printed empty boxes where its paper asks for MALE and FEMALE.
     * The office would hand that back.
     *
     * The split is not extra information. MCG-CENRO-FO-001 reads "TOTAL NO. OF
     * EMPLOYEES: MALE ___ FEMALE ___" — the two boxes ARE the total, which is
     * why they must add up to it below rather than merely not exceed it.
     */
    /*
     * The labels match the field labels word for word, and have to: this is
     * what Review prints under "still missing", so a summary naming "Female
     * Employees" beside a box headed "Number of Female Employees" sends the
     * applicant looking for a field that is not there. Both now read the one
     * OPERATION_LABELS entry, so they cannot drift apart again.
     */
    for (const [key, label] of [
      ['male_employees', OPERATION_LABELS.male_employees],
      ['female_employees', OPERATION_LABELS.female_employees],
    ] as const) {
      push(
        numericIssue({
          key,
          label,
          value: draft[key],
          required: true,
          blankMessage: 'Enter how many of your employees are '
            +(key === 'male_employees' ? 'male' : 'female')
            +'. Enter 0 if none.',
          integer: true,
          max: MAX_COUNT,
          maxMessage: 'Enter a headcount below 100,000.',
        }),
      )
    }
    push(
      numericIssue({
        key: 'employees_in_lgu',
        label: OPERATION_LABELS.employees_in_lgu,
        value: draft.employees_in_lgu,
        required: true,
        blankMessage: 'Enter how many of your employees live in Malabon. Enter 0 if none.',
        integer: true,
        max: MAX_COUNT,
        maxMessage: 'Enter a headcount below 100,000.',
      }),
    )
    /*
     * ── "These must add up to your total" was checked here ────────────────
     *
     * It cannot fail any more. The total is the sum, so the applicant can no
     * longer be told that the number they typed disagrees with the two they
     * typed beside it — the form does the addition instead of marking it.
     */
    const total = derivedTotal
    const inLgu = toInt(draft.employees_in_lgu)
    if (total !== undefined && inLgu !== undefined && inLgu > total) {
      issues.push({
        key: 'employees_in_lgu',
        label: OPERATION_LABELS.employees_in_lgu,
        message: 'This can’t be more than your total number of employees.',
      })
    }
    /*
     * ── The old "cannot EXCEED the total" rule lived here ─────────────────
     *
     * It was deliberately loose, and the reasoning was sound at the time: the
     * split was OPTIONAL, this step autosaves half-typed, and a
     * must-equal-total rule would have lit up the moment somebody typed the
     * male count and before they reached the female box — an error for not
     * having finished typing.
     *
     * Both halves of that changed together. The client chose must-equal on
     * 9 September 2026 ("TOTAL NO. OF EMPLOYEES: MALE ___ FEMALE ___" — the two
     * boxes ARE the total on CENRO's paper), and requiring both fields is what
     * makes it safe: the check above runs only when male, female and the total
     * all parse, so a half-typed split reports "Number of Female Employees is
     * missing" rather than "your arithmetic is wrong". The typing complaint
     * the loose rule existed to avoid cannot arise.
     *
     * The strict rule is a superset — 3 male + 4 female against a total of 5
     * still fails — so nothing it caught is now let through.
     */
    for (const [key, label] of [
      ['delivery_vehicles_motorized', OPERATION_LABELS.delivery_vehicles_motorized],
      ['delivery_vehicles_other', OPERATION_LABELS.delivery_vehicles_other],
    ] as const) {
      push(
        numericIssue({
          key,
          label,
          value: draft[key],
          required: false,
          blankMessage: '',
          integer: true,
          max: MAX_COUNT,
          maxMessage: 'Enter a count below 100,000.',
        }),
      )
    }
    /*
     * The signboard's area, required once "Has a signboard or billboard" is
     * ticked, because the tick promises the signage fee and the area is the
     * only thing that fee is priced on (Sec. 3Z.01(1), per sq. m. or
     * fraction). Checked as the business area is: a positive number of
     * square metres under the same ceiling.
     */
    if (draft.flags.includes('has_signage')) {
      push(
        numericIssue({
          key: 'sign_billboard_sqm',
          label: OPERATION_LABELS.sign_billboard_sqm,
          value: draft.sign_billboard_sqm,
          required: true,
          blankMessage: 'Enter the area of your signboard in square metres.',
          positive: true,
          max: MAX_FLOOR_AREA,
          maxMessage: 'Enter the signboard area in square metres, not square centimetres.',
        }),
      )
    }
  }

  if (has('OCCUPANCY')) {
    if (!draft.occupancy_group) {
      issues.push({
        key: 'occupancy_group',
        label: 'Occupancy Group',
        message: 'Choose the occupancy group your building falls under.',
      })
    } else if (draft.occupancy_group === 'j1') {
      if (!has('BUSINESS')) {
        push(
          numericIssue({
            key: 'floor_area_sqm',
            label: 'Floor Area',
            value: draft.floor_area_sqm,
            required: true,
            blankMessage: 'Group J-1 is assessed by floor area. Enter it in square metres.',
            positive: true,
            max: MAX_FLOOR_AREA,
            maxMessage: 'Enter the floor area in square metres, not square centimetres.',
          }),
        )
      }
    } else {
      push(
        numericIssue({
          key: 'construction_cost',
          label: 'Construction Cost',
          value: draft.construction_cost,
          required: true,
          blankMessage: 'Enter the construction cost of the building, in pesos.',
          positive: true,
          max: MAX_PESOS,
          maxMessage: 'That is higher than this form accepts. Check the amount in pesos.',
        }),
      )
    }
  }

  /*
   * Asked off the declared category, not off a permit type — see
   * STALL_PRICED_CATEGORIES. Required when it is asked at all, because a
   * category that is priced per stall cannot be priced without the count: a
   * blank would silently bill a market operator one flat business-permit fee.
   */
  if (needsStallCount(draft.categories)) {
    push(
      numericIssue({
        key: 'stall_count',
        label: 'Number of Stalls',
        value: draft.stall_count,
        required: true,
        blankMessage: 'Enter how many stalls are in the market.',
        integer: true,
        positive: true,
        max: MAX_COUNT,
        maxMessage: 'Enter a count below 100,000.',
      }),
    )
  }

  return issues
}

/** Assemble the API fee_profile payload from the draft inputs. */
export function buildFeeProfile(
  draft: FeeProfileDraft,
  opts: {
    applicationType: ApplicationType
    /** Selected permit-type codes (BUSINESS, OCCUPANCY, ZONING, …). */
    permitCodes: string[]
    /** psic_code_id of each declared line of business, in order. */
    lineIds: number[]
    /**
     * BPLO item B7, asked once on Business Operation — the whole business's
     * capital investment, as typed.
     *
     * It used to be asked PER LINE on this step, and that was our invention:
     * the paper has one box. Two figures for one quantity meant an applicant
     * could enter ₱150k and ₱100k against their lines and ₱250k as the total,
     * with nothing to stop the two disagreeing.
     *
     * `FeeCalculator` needed no change to accept it. Both the `min_capitalization`
     * condition and the `capitalization` basis already read
     * `$line['capitalization'] ?? $profile['capitalization']` — a profile-level
     * figure was always a supported path, we simply never sent one.
     *
     * What DOES change is the arithmetic on a multi-line filing: every line is
     * now priced against the whole capital rather than its own share, so a rule
     * graduated by capitalization can land in a higher bracket. That follows the
     * paper, which asks the city to assess off one total.
     */
    capitalInvestment?: string
  },
): FeeProfile {
  const isRenewal = opts.applicationType === 'renewal'
  const has = (code: string) => opts.permitCodes.includes(code)

  const lines: FeeProfileLine[] = []
  for (const id of opts.lineIds) {
    const cat = draft.categories[id]
    /*
     * EVERY declared line is sent now, not only the ones with a category typed
     * into them. That skip was right while the applicant did the classifying —
     * a line with no answer had nothing to contribute — and is wrong now that
     * the server classifies: dropping the line drops its psic_code_id, which
     * is the only thing the derivation has to go on, and its gross sales with
     * it.
     */
    lines.push({
      // psic_code_id keys the line back to the Location & Zoning selection so a reopened
      // draft restores each category onto the right line of business.
      psic_code_id: id,
      /*
       * Normalised again at the boundary, deliberately, even though the step
       * already stores slugs. This is the last line of code before the value
       * reaches FeeCalculator, and the draft can arrive from somewhere the
       * step never touched — feeProfileToDraft rehydrating a filing saved
       * before this screen offered labels, holding whatever was typed then.
       * Idempotent, so a value that is already a slug passes through unchanged.
       */
      /*
       * Only when the applicant actually typed one, which now means only
       * 00000 "Other (not listed)" and drafts saved under the old question.
       * Sending an empty string would be worse than sending nothing:
       * FeeCalculator::classify leaves an EXISTING category alone by design,
       * so an empty one would suppress the derivation and bill no tax at all.
       *
       * Still normalised at the boundary. This is the last line of code before
       * the value reaches FeeCalculator, and the draft can arrive from
       * somewhere the step never touched — feeProfileToDraft rehydrating a
       * filing saved before this screen offered labels. Idempotent, so a value
       * that is already a slug passes through unchanged.
       */
      ...(cat?.category.trim() ? { category: normalizeCategory(cat.category) } : {}),
      // Sec. 2J.02(c). The server ignores it unless the code branches on it.
      ...(cat?.essentials ? { essentials: true } : {}),
      ...(isRenewal ? { gross_sales: toNumber(cat?.gross_sales ?? '') } : {}),
      // No per-line capitalization: it is one figure at profile level now, and
      // `FeeCalculator` falls back to it for every line.
    })
  }

  const flags = [...draft.flags]
  if (isRenewal && draft.no_gross_sales) flags.push('no_gross_sales_declared')

  return {
    ...(lines.length > 0 ? { lines } : {}),
    // BPLO item B7, at profile level — one figure for the filing, which every
    // line falls back to. See the note on `capitalInvestment` above.
    ...(toNumber(opts.capitalInvestment ?? '') === undefined
      ? {}
      : { capitalization: toNumber(opts.capitalInvestment ?? '') }),
    ...(draft.business_structure
      ? { business_structure: draft.business_structure as FeeProfile['business_structure'] }
      : {}),
    ...(has('BUSINESS')
      ? {
          floor_area_sqm: toNumber(draft.floor_area_sqm),
          // Read by the CPDD, BFP and OBO sheets, locked (10 November 2026).
          storeys: toInt(draft.storeys),
          employees: toInt(totalEmployees(draft.male_employees, draft.female_employees)),
          male_employees: toInt(draft.male_employees),
          female_employees: toInt(draft.female_employees),
          employees_in_lgu: toInt(draft.employees_in_lgu),
          delivery_vehicles_motorized: toInt(draft.delivery_vehicles_motorized),
          delivery_vehicles_other: toInt(draft.delivery_vehicles_other),
          // Only while the box is ticked: an unticked sign has no area to bill.
          ...(draft.flags.includes('has_signage')
            ? { sign_billboard_sqm: toNumber(draft.sign_billboard_sqm) }
            : {}),
        }
      : {}),
    ...(has('OCCUPANCY')
      ? {
          occupancy_group: draft.occupancy_group || undefined,
          ...(draft.occupancy_group === 'j1'
            ? { floor_area_sqm: toNumber(draft.floor_area_sqm) }
            : { construction_cost: toNumber(draft.construction_cost) }),
        }
      : {}),
    // Sent whenever the declared category is priced per stall, whatever permits
    // the filing carries. See STALL_PRICED_CATEGORIES.
    ...(needsStallCount(draft.categories) ? { stall_count: toInt(draft.stall_count) } : {}),
    flags,
  }
}

/**
 * Reverse of buildFeeProfile: hydrate the draft inputs from a saved
 * fee_profile so reopening a draft restores everything the applicant typed.
 * Lines match by psic_code_id when present, falling back to save order.
 */
export function feeProfileToDraft(
  profile: FeeProfile | null | undefined,
  lineIds: number[],
): FeeProfileDraft {
  if (!profile) return EMPTY_FEE_PROFILE
  const str = (v: number | undefined) => (v != null ? String(v) : '')
  // Money comes back as a plain number and goes straight into a grouped input.
  const money = (v: number | undefined) => (v != null ? formatAmountInput(String(v)) : '')
  const categories: Record<number, FeeCategoryDraft> = {}
  ;(profile.lines ?? []).forEach((line, index) => {
    const id = line.psic_code_id ?? lineIds[index]
    if (id == null) return
    categories[id] = {
      category: line.category ?? '',
      gross_sales: money(line.gross_sales),
      capitalization: money(line.capitalization),
      // Sec. 2J.02(c), as the applicant answered it. Absent on a draft saved
      // before the question existed, which is the same as "No".
      essentials: line.essentials ?? false,
    }
  })
  const flags = profile.flags ?? []
  return {
    business_structure: profile.business_structure ?? '',
    categories,
    floor_area_sqm: str(profile.floor_area_sqm),
    storeys: str(profile.storeys),
    /*
     * Derived on the way IN as well, with the stored value as the fallback.
     * A profile saved before 24 September 2026 can hold a total that its own
     * halves do not add up to — the form used to allow typing one and only
     * complained at validation time — and rehydrating that verbatim would put
     * a number in a box that now claims to compute itself.
     */
    employees:
      totalEmployees(str(profile.male_employees), str(profile.female_employees)) ||
      str(profile.employees),
    male_employees: str(profile.male_employees),
    female_employees: str(profile.female_employees),
    employees_in_lgu: str(profile.employees_in_lgu),
    delivery_vehicles_motorized: str(profile.delivery_vehicles_motorized),
    delivery_vehicles_other: str(profile.delivery_vehicles_other),
    occupancy_group: profile.occupancy_group ?? '',
    construction_cost: money(profile.construction_cost),
    stall_count: str(profile.stall_count),
    // Blank on a filing ticked before the area was asked: it is asked again.
    sign_billboard_sqm: str(profile.sign_billboard_sqm),
    flags: flags.filter((f) => f !== 'no_gross_sales_declared'),
    no_gross_sales: flags.includes('no_gross_sales_declared'),
  }
}

/** Labels for the wizard's "Still needed on this part" line. */
/*
 * OPERATION_ISSUE_KEYS was here: the set of issue keys belonging to the
 * Business Operation step, which existed only because the fee draft was
 * written by TWO steps and each had to be told which issues were its own —
 * otherwise Business Operation blocked on a Revenue Code category the
 * applicant had not been shown yet.
 *
 * One step writes the whole draft since 16 September 2026, when the Tax
 * Classification & Fees step was removed, so there is no split to describe and
 * no scope to pass. Every caller now asks for the whole draft, which is what
 * Review always asked for: a filing is not submittable while anything is
 * missing, wherever it was meant to be typed.
 */

/**
 * BPLO item B7 — the one capital-investment figure, checked as the per-line
 * capitalization used to be.
 *
 * Exported rather than folded into `feeProfileIssues` because the value does not
 * live in `FeeProfileDraft`: it is `businesses.capital_investment`, held in the
 * wizard's own form state. Same rules as the field it replaced — required on a
 * NEW filing, positive, and bounded by the same ceiling — so the merge did not
 * quietly relax what a new business has to declare.
 *
 * A renewal is not asked: its business tax is assessed on last year's gross
 * sales, not on capital, which is why the old per-line field was `isNew` too.
 */
export function capitalInvestmentMissing(
  value: string,
  applicationType: ApplicationType,
): string[] {
  if (applicationType !== 'new') return []

  const issue = numericIssue({
    key: 'capital_investment',
    // Numbered to match the field, so the 'Still needed on this part'
    // summary names what the applicant can actually find on screen.
    label: OPERATION_LABELS.capital_investment,
    /*
     * Coerced, and not defensively — this took the whole wizard down.
     *
     * `businesses.capital_investment` has no cast on the model, so the API
     * sends it as a JSON NUMBER. Hydration wrote it straight into form state
     * with `?? ''`, which does nothing to a number, and the first thing this
     * validator does is call `.trim()` on it: "rule.value.trim is not a
     * function", thrown during render, and with no error boundary in the app
     * the entire page went blank. It only happened on a REOPENED draft of a
     * business that had a figure saved, which is why it survived a typecheck
     * and a full test run.
     *
     * The real fix is at the boundary — hydration formats it as the text field
     * expects — and this stays because a validator that a caller can crash is
     * the wrong shape regardless of who calls it correctly today.
     */
    value: String(value ?? ''),
    required: true,
    blankMessage: 'Enter the capital you are putting into this business, in pesos.',
    positive: true,
    max: MAX_PESOS,
    maxMessage: 'That is higher than this form accepts. Check the amount in pesos.',
  })

  return issue ? [issue.label] : []
}

export function feeProfileMissing(
  draft: FeeProfileDraft,
  opts: {
    applicationType: ApplicationType
    permitCodes: string[]
    lines: { id: number; title: string; category?: string | null; categoryBranch?: string | null }[]
  },
): string[] {
  // The whole draft, always. See the note where the scope filter used to be.
  return [...new Set(feeProfileIssues(draft, opts).map((issue) => issue.label))]
}

/* ── Small local pieces (match the wizard's form-sheet language) ────────── */

/*
 * SectionMarker drew a lettered chip beside a heading — D, E, F — continuing
 * the wizard's own A/B/C lettering. It made sense while these fields were a
 * step of their own; inside Business Operation, whose items are numbered 1-8
 * straight off MCG-BPLO-FO-001, a letter would claim a section of that form
 * which does not exist. Plain headings instead. The component is recoverable
 * from git if a lettered step ever comes back.
 */

/** The essential commodities of Revenue Code Sec. 2J.02(c), taxed at half rate. */
const ESSENTIALS_LIST =
  'Rice and corn, flour, meat, dairy and processed food, sugar and salt, cooking oil and ' +
  'cooking gas, laundry soap and detergents, medicine, fertiliser and other farm inputs, ' +
  'animal feeds, school supplies, cement. These are taxed at half the ordinary rate ' +
  '(Revenue Code Sec. 2J.02(c)).'

/**
 * How the Revenue Code classifies this trade — stated, not asked.
 *
 * ── Why this replaced a question ──────────────────────────────────────────
 *
 * The applicant used to pick their own class from a type-ahead of 273 Revenue
 * Code labels, under the heading "Tax Classification (Malabon Revenue Code)".
 * It was not merely a hard question to put to a shopkeeper. It was MIS-BILLING,
 * because two fee groups key on two different vocabularies and the screen
 * offered one box: `business_tax` matches the 22 broad classes of Sec. 2J.02,
 * `mayors_permit` the 117 fine categories of Sec. 3A.03.
 *
 * Measured on a carinderia with ₱1,200,000 of gross sales and 45 sq. m.:
 * answering "Carinderia" billed ₱2,218.25 and answering "Restaurant" billed
 * ₱11,707.00. The more accurate answer was the one that lost ₱9,750 of
 * business tax — 81% of the bill — and no applicant could get it right,
 * because the correct figure needs both keys at once.
 *
 * The line of business decides both, so `psic_codes.category` and
 * `psic_codes.permit_category` carry them and nobody is asked. See
 * App\Support\TaxClassification for the mapping and its open questions.
 *
 * ── Why it is shown at all, rather than silently applied ──────────────────
 *
 * Because it moves the money. The class picks the schedule the whole business
 * tax is computed from, and an applicant signing for an amount is entitled to
 * see the assumption underneath it — the same reasoning that kept the business
 * structure visible in this step's intro after its field was removed. It is
 * `readOnly`-in-spirit: a statement with the route to change it, which is to
 * change the line of business in Location & Zoning.
 *
 * ── The one question that survives ───────────────────────────────────────
 *
 * Sec. 2J.02(c) halves the rate for dealers in essential commodities, and no
 * industrial classification can tell rice from radios: a sari-sari store sells
 * both. Asked for the 17 codes whose `categoryBranch` says so, and for those
 * only — the other 118 either carry the answer in the trade itself (a pharmacy
 * is always essential, a jeweller never) or have no half-rate form to move to.
 *
 * Yes first, as everywhere else on this wizard, and a real radiogroup rather
 * than two `aria-pressed` toggles: the answers are mutually exclusive and
 * `aria-pressed` would announce two independent switches that never say
 * picking one unpicks the other.
 */
function DerivedTaxClass({
  line,
  essentials,
  onEssentials,
}: {
  line: { title: string; category?: string | null; categoryBranch?: string | null }
  essentials: boolean
  onEssentials: (next: boolean) => void
}) {
  const label = line.category ? categoryDisplayText(line.category) : null
  const asks = line.categoryBranch === 'essentials'

  return (
    <div>
      <FieldLabel>Taxed as</FieldLabel>
      <p className="text-sm font-semibold text-ink">{label}</p>
      {/*
        One line since 10 November 2026 (the compact pass); it read "Worked
        out from your line of business under the Malabon Revenue Code. To
        change it, change the line of business in Location & Zoning."
      */}
      <p className="mt-1 text-xs text-ink-secondary">
        From your line of business; change that in Location &amp; Zoning.
      </p>

      {asks && (
        <div className="mt-3">
          <FieldLabel required>Do you mainly sell essential commodities?</FieldLabel>
          {/*
            One visible line since 10 November 2026. The full Sec. 2J.02(c)
            list is what an applicant answers against, so it is kept: on hover
            (`title`) and read out in full through `aria-describedby`.
          */}
          <p
            id={`essentials-help-${line.title}`}
            title={ESSENTIALS_LIST}
            className="mb-2 text-xs text-ink-secondary"
          >
            Rice, meat, cooking oil, soap, medicine and the like; taxed at half rate.
            <span className="sr-only"> The full list: {ESSENTIALS_LIST}</span>
          </p>
          <div
            role="radiogroup"
            aria-label="Do you mainly sell essential commodities?"
            aria-describedby={`essentials-help-${line.title}`}
            className="flex flex-wrap gap-2"
          >
            {[
              { value: true, label: 'Yes' },
              { value: false, label: 'No' },
            ].map((opt) => {
              const selected = essentials === opt.value

              return (
                <button
                  key={opt.label}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onEssentials(opt.value)}
                  className={`rounded-md border px-4 py-2 text-sm font-medium transition-colors ${
                    selected
                      ? 'border-royal bg-input text-ink'
                      : 'border-input-border bg-input/60 text-ink-secondary hover:bg-input'
                  }`}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function FlagCheckbox({
  flag,
  checked,
  onToggle,
}: {
  flag: { value: string; label: string; hint: string }
  checked: boolean
  onToggle: () => void
}) {
  /*
   * The hint is one line since 10 November 2026 (the compact pass, three
   * across): `truncate` clips it on screen only, so a screen reader still
   * reads it whole, and `title` shows it whole on hover. The label is
   * never clipped — it is the thing being ticked.
   */
  return (
    <label
      title={flag.hint}
      className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-input-border bg-input/50 px-3 py-2 transition-colors hover:bg-input"
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        className="mt-0.5 h-4 w-4 shrink-0 accent-royal"
      />
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-ink">{flag.label}</span>
        <span className="block truncate text-xs text-ink-secondary">{flag.hint}</span>
      </span>
    </label>
  )
}

/*
 * `FieldError` used to be defined here — an inline paragraph under the field,
 * the same eight lines as the wizard's own copy. It is imported from Proto
 * now, because on 24 September 2026 it stopped being a paragraph and became a
 * bubble over the label, and two independent copies of a thing that was about
 * to change is how one of the two stays a paragraph forever.
 */

/**
 * A number input that formats as it is typed: amounts group in thousands,
 * counts stay whole. Nothing but digits (and a decimal point for the two
 * decimal kinds) can be entered, so a stray letter never reaches the fee engine.
 *
 * `money` and `area` group and accept decimals identically; they differ only on
 * blur, where money pads to centavos and an area does not. A floor area is not
 * currency — "45.00 sqm" claims a precision nobody measured — and it comes back
 * from a saved draft as "45" (`feeProfileToDraft` uses `str` for it, `money`
 * only for the peso fields), so padding it would make the field change shape
 * between typing it and reloading it. That inconsistency is the thing item 12
 * is about; do not fix it by padding both.
 */
function NumberField({
  label,
  required,
  optional,
  kind,
  value,
  onChange,
  onBlur,
  error,
  placeholder,
  locked,
  className,
  box,
  hint,
}: {
  label: string
  required?: boolean
  /** May be left blank; prints "(optional)" (client, 17 October 2026). */
  optional?: boolean
  kind: 'money' | 'area' | 'count'
  value: string
  onChange: (next: string) => void
  onBlur: () => void
  error: string
  placeholder?: string
  /**
   * Inert because another answer on this step has already settled it.
   *
   * `readOnly`, never `disabled`: a disabled input drops out of the tab order
   * and most screen readers skip past it entirely, so an applicant using one
   * would tab from the category straight to the next line of business and never
   * learn that a gross sales field exists, let alone why it is closed. Read-only
   * looks identical and stays announceable — the same reason the carried-over
   * fields on the office sheets use it.
   */
  locked?: boolean
  /** Classes for the CELL, so a caller can place it on a grid. */
  className?: string
  /**
   * A ceiling for the BOX, where the cell's own is wrong.
   *
   * The default 9rem suits a count standing alone in the page. Section B's
   * figures pass `w-full` instead: they sit on a column grid, where the cell
   * is already the width the row allows, and a capped box ended short of the
   * column line that every other box on that grid reaches — the "tiny boxes
   * in wide empty panels" Ken pointed at on 6 October 2026.
   */
  box?: string
  /**
   * Examples, carried in the accessible name rather than printed.
   *
   * "Motorized (truck, van, motor vehicle)" was the widest thing in its
   * group, over a box holding one digit. The parenthetical is an example, so
   * it moves where examples belong — but it cannot simply be dropped, because
   * "Other" alone tells a screen-reader user nothing about what it counts.
   */
  hint?: string
}) {
  const format = kind === 'count' ? formatCountInput : formatAmountInput
  /*
   * A read-only field is still focusable — deliberately, so a screen reader
   * reaches it — so it still blurs. Padding it would rewrite an answer the
   * applicant cannot edit, which is the one place a formatter has no business.
   */
  const commit = () => {
    if (kind === 'money' && !locked) {
      const padded = padAmountInput(value)
      if (padded !== value) onChange(padded)
    }
    onBlur()
  }
  return (
    <div className={`relative ${className ?? ''}`}>
      {/*
        FieldLabel renders a span, so the visible label was not attached to
        anything: a screen reader announced the placeholder, or on fields
        without one, nothing at all. Wrapping in a real label associates them
        without needing an id on every field (WCAG 2.1 AA 1.3.1 / 3.3.2, and
        PRODUCT.md's "no placeholder-as-label"). The error stays outside the
        label so it is not read as part of the field's name.
      */}
      <label className="block">
        <FieldLabel required={required} optional={optional}>
          {label}
          {hint && <span className="sr-only"> ({hint})</span>}
        </FieldLabel>
        <input
          inputMode={kind === 'count' ? 'numeric' : 'decimal'}
          value={value}
          onChange={(e) => onChange(format(e.target.value))}
          onBlur={commit}
          placeholder={placeholder}
          readOnly={locked}
          aria-readonly={locked || undefined}
          aria-invalid={Boolean(error)}
          /*
            Capped, not full width. A count is at most a few digits and this
            box sat in a half-form cell — the "field boxes being too long or
            big" the client asked about, fourteen times over on this step.
          */
          className={`${inputCls} tnum ${box ?? 'max-w-[9rem]'} ${
            locked ? 'cursor-not-allowed bg-line/60 text-ink-secondary' : ''
          }`}
        />
      </label>
      {error && <FieldError>{error}</FieldError>}
    </div>
  )
}

export function FeeProfileStep({
  applicationType,
  registrationType,
  permitCodes,
  lines,
  value,
  onChange,
  scope,
}: {
  applicationType: ApplicationType
  /**
   * Item 72 — the Form of Organization answered in Business Information, which
   * IS the business structure. Given, this step shows the answer instead of
   * asking for it again; blank, it asks (see the section below).
   */
  registrationType?: string
  /** Selected permit-type codes. */
  permitCodes: string[]
  /**
   * Lines of business declared in Location & Zoning, each carrying what the
   * Revenue Code does with it.
   *
   * `category` is the Sec. 2J.02 tax class derived from the PSIC code, and
   * `categoryBranch` names the follow-up the Code still forces. Both come
   * straight from the reference table; the step displays them and asks at most
   * one Yes/No, rather than asking the applicant to classify themselves.
   *
   * A null `category` means the code cannot classify itself — only 00000
   * "Other (not listed)", where the applicant typed their own trade — and the
   * old question is asked for that line alone.
   */
  lines: {
    id: number
    title: string
    category?: string | null
    categoryBranch?: string | null
  }[]
  value: FeeProfileDraft
  onChange: (next: FeeProfileDraft) => void
  /**
   * Which half of the fee inputs to draw, and where on the page.
   *
   * `paper` is MCG-BPLO-FO-001 section B's own four figures — business area
   * (B1), the employee counts and their split (B2), how many live in the LGU
   * (B3), delivery units (B4). `extras` is what the fee engine needs that the
   * paper does not ask for: how the trade is taxed, gross sales, and what the
   * business does that carries a fee of its own.
   *
   * Both mount on the Business Operation step, and the split is what keeps
   * them in ORDER. The paper's items 1-8 run in sequence and items 5-8 are
   * drawn by ApplyWizard rather than here, so a single mount would wedge the
   * classification and the fee questions between items 4 and 5. Two mounts put
   * `paper` before item 5 and `extras` after item 8.
   *
   * Until 16 September 2026 `extras` was a step of its own, "Tax
   * Classification & Fees". The client removed it as absent from the paper
   * form, and most of what it held went with it: the mode of payment (stored,
   * read by nothing), the occupancy boxes (never rendered at all), the storey
   * count (priced nothing) and the 273-label classification picker (derived
   * from the line of business now, and mis-billing while it was asked). What
   * survived is small enough to sit with the answers it depends on.
   *
   * One component rather than two files, because all of it writes the same
   * `FeeProfileDraft` and shares `NumberField`, the touched-state tracking and
   * `errorFor`. Splitting it would duplicate those three, and the duplicate
   * would drift the first time a validation rule changed.
   */
  scope: 'paper' | 'extras'
}) {
  const isRenewal = applicationType === 'renewal'
  const hasBusiness = permitCodes.includes('BUSINESS')
  const showStallCount = needsStallCount(value.categories)
  /*
   * The structure carried over from Business Information, matched to its
   * label. Unrecognised values fall through to null and the question is asked
   * normally — showing a raw slug like "sole_proprietorship" read-only would be
   * worse than asking.
   */
  const derivedStructure = STRUCTURES.find((s) => s.value === registrationType) ?? null

  /*
   * Errors surface once a field has been left, or immediately if what is in
   * it cannot be used. A step full of red before the applicant has typed
   * anything reads as an accusation, not as help.
   */
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const touch = (key: string) => setTouched((t) => ({ ...t, [key]: true }))
  const issues = feeProfileIssues(value, { applicationType, permitCodes, lines })
  const errorFor = (key: string, raw: string) => {
    const issue = issues.find((i) => i.key === key)
    if (!issue) return ''

    return touched[key] || raw.trim() !== '' ? issue.message : ''
  }

  function set<K extends keyof FeeProfileDraft>(key: K, v: FeeProfileDraft[K]) {
    onChange({ ...value, [key]: v })
  }

  /**
   * One of the two halves, and the total that follows from it, in a single
   * update.
   *
   * The stored `employees` is kept in step rather than left to be derived at
   * every read: the Confirm step's summary, the office sheets and the
   * autosave all take the draft as it stands, and a draft whose total
   * disagreed with its own halves would be wrong in three places that have no
   * business doing arithmetic.
   */
  function setEmployeeHalf(key: 'male_employees' | 'female_employees', v: string) {
    const next = { ...value, [key]: v }
    onChange({ ...next, employees: totalEmployees(next.male_employees, next.female_employees) })
  }

  function setCategory(id: number, patch: Partial<FeeCategoryDraft>) {
    const current = value.categories[id] ?? { category: '', gross_sales: '', capitalization: '' }
    set('categories', { ...value.categories, [id]: { ...current, ...patch } })
  }

  /*
   * What the category box SHOWS, which is not what it stores.
   *
   * The draft holds the slug — that is the contract with FeeCalculator — so
   * the input cannot be bound straight to it or the applicant would watch
   * "Tailor / dress shop" turn into `tailor_dress_shop` under the cursor, and
   * would not be able to type a space. The typed text lives here instead and
   * the slug is derived from it on every keystroke.
   *
   * Absent means "not typed into on this visit", and the box falls back to
   * reading the stored slug back out — which is how a reopened draft shows
   * words rather than a slug. Keyed by psic_code_id, same as the draft.
   */
  const [categoryText, setCategoryText] = useState<Record<number, string>>({})
  const categoryShown = (id: number, slug: string) =>
    categoryText[id] ?? categoryDisplayText(slug)
  function typeCategory(id: number, typed: string) {
    setCategoryText((t) => ({ ...t, [id]: typed }))
    setCategory(id, { category: normalizeCategory(typed) })
  }

  function toggleFlag(flag: string) {
    set(
      'flags',
      value.flags.includes(flag) ? value.flags.filter((f) => f !== flag) : [...value.flags, flag],
    )
  }

  const onPaper = scope === 'paper'
  const onExtras = scope === 'extras'

  /*
   * ── "How your trade is taxed" only when it asks something ───────────────
   *
   * Client, 20 October 2026: *"Can you remove the How your trade is taxed Tax
   * Classification part? I don't find displaying it necessary because there
   * is nothing to answer in that part."* For most trades the classification
   * is worked out from the line of business and the block only reported it.
   * It stays for the filings where it does ask: a line with no derived
   * class (the picker), one whose class turns on essential commodities, a
   * renewal (gross sales), or a draft that arrived without a structure. The
   * class itself is unchanged and still shown to the reviewing officer.
   */
  const taxAsksSomething =
    !derivedStructure ||
    isRenewal ||
    lines.some((line) => !line.category || line.categoryBranch === 'essentials')

  /*
   * Section letters only make sense on the fee half. The operation half is
   * drawn INSIDE the wizard's Section B, which puts up its own marker, so a
   * second lettered heading there would number a subsection as though it were a
   * section of the paper.
   */
  /*
   * The lettered SectionMarkers went with the step. They continued the
   * wizard's own A/B/C lettering, which only made sense while this was a step
   * of its own; inside Business Operation, whose items are numbered 1-8 from
   * the paper, a letter would claim a section MCG-BPLO-FO-001 does not have.
   * Plain headings instead.
   */

  return (
    /* `space-y-5` (was 8): the compact pass, 10 November 2026. */
    <div className="space-y-5">
      {/*
        ── The opening paragraph is gone — 6 October 2026 ───────────────────

        It read: "At the counter a clerk works these out and writes the amount
        into the form's 'Assessed Fee' box by hand. BizTrack computes it
        instead, under the Revenue Code (Ord. A10-2016), so it has to ask what
        the clerk would have determined. Assessed as a <structure> — change
        that on Business Information." Ken had it removed as too much text.

        Its last clause was where the structure the tax assumes was shown,
        after item 72 took the read-only Business Structure box away; nothing
        on this step names it now. The value is unaffected — ApplyWizard still
        syncs `feeDraft.business_structure` from the Form of Organization. If
        an applicant needs to see the assumption again, a clause like that one
        is the way back, not the old box.
      */}

      {/* ── Structure + per-line classification ─────────────────────────── */}
      {onExtras && taxAsksSomething && (
      <section>
        <h2 className="text-[15px] font-bold text-ink">How your trade is taxed</h2>
        <div className="mt-3 space-y-3">
          {derivedStructure ? (
            /*
             * Item 72 — nothing. The answer was a clause of this step's
             * opening paragraph until that paragraph went on 6 October 2026;
             * see the note at the top of the return.
             *
             * This was a read-only `Business Structure` field mirroring the Type
             * of Registration from Business Information, and the argument for it
             * was sound: the structure changes the tax, so the applicant should
             * see what the step assumed about them rather than have it applied
             * silently. The client removed it as duplication on 16 September
             * 2026, and by then the better answer to the same worry had arrived
             * — the estimate panel at the foot of this step shows the actual
             * computed figures, which is what they are really signing for.
             *
             * So the fact survived as one clause of the intro rather than as a
             * repeated field with its own label, hint and read-only box, and
             * now not at all. The VALUE is untouched: ApplyWizard syncs
             * `feeDraft.business_structure` from `form.registration_type` in its
             * own effect, so removing the display removed nothing the fee engine
             * reads. The branch below still ASKS, for the draft that arrived
             * without a structure at all.
             */
            null
          ) : (
            /*
             * Only reachable if the registration type never arrived — a draft
             * saved before it was required, say. Better to ask than to leave the
             * fee engine without a structure it needs.
             */
            <div>
              <FieldLabel required>Business Structure</FieldLabel>
              <div className="flex flex-wrap gap-2.5">
                {STRUCTURES.map((s) => {
                  const selected = value.business_structure === s.value
                  return (
                    <button
                      key={s.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => set('business_structure', selected ? '' : s.value)}
                      className={`flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-medium transition-colors ${
                        selected
                          ? 'border-royal bg-input text-ink'
                          : 'border-input-border bg-input/60 text-ink-secondary hover:bg-input'
                      }`}
                    >
                      <span
                        className={`h-3.5 w-3.5 rounded-full border-2 ${
                          selected ? 'border-royal bg-royal' : 'border-input-border bg-white'
                        }`}
                      />
                      {s.label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/*
            This block used to be headed "Line of Business Classification" and
            its input labelled bare "Category", which read as the step asking
            again what Location & Zoning had already been told. Testers filed it
            alongside the genuinely duplicated capital box. It is not a
            duplicate: the line of business is the trade, this is the bracket the
            Revenue Code taxes that trade under, and there are 273 of these
            against 135 PSIC codes — `psic_codes.category` is empty for all 135,
            so nothing can derive one from the other. PSIC 56101 "Restaurants and
            carinderia" alone fans out to carinderia, restaurant, fastfood_chain,
            cafe_cafeteria and five more, at different rates. Only the words
            changed here; the field, its value and where it is stored did not.
          */}
          <div>
            <FieldLabel required>Tax Classification (Malabon Revenue Code)</FieldLabel>
            {/*
              The hint that stood here went on 6 October 2026, at Ken's request
              ("too much text"): "Not the line of business again — the Revenue
              Code bracket it is taxed under. A carinderia and a franchised
              fast-food branch are both food, at different rates. Start typing
              to pick the closest match from the list; the reviewing officer
              checks it." The note above says why the field is not a
              duplicate; the input's `aria-describedby` no longer points here.
            */}
            {/*
              * The list offers the LABEL as the option value, and the slug is
              * recovered from it by normalizeCategory when the answer is
              * stored. This looks like the wrong way round — `<option
              * value={slug} label={human}>` is the attribute pair that exists
              * for exactly this — so here is why it is not used, measured in
              * Chrome for Testing 1xx on macOS rather than assumed.
              *
              * Chromium renders a datalist row that has a `label` as TWO
              * lines: the value and the label, one above the other. The popup
              * is a separate OS window and sizes itself to what it paints, so
              * it can be measured even though it cannot be screenshotted — one
              * option, one typed character, popup window geometry read back:
              *
              *   value "x",    no label      -> 164 x 58   (one line)
              *   value "x",    label 41 ch   -> 413 x 74   (two lines)
              *   value 41 ch,  label "x"     -> 459 x 74   (two lines, and the
              *                                  width is the VALUE's width)
              *
              * The row grows by a line the moment a label exists, and a long
              * value still drives the popup wide. So `label` does not replace
              * the value on screen in Chromium, it is printed underneath it —
              * the applicant would still read `tailor_dress_shop`, which is
              * the entire complaint. Firefox does substitute the label, which
              * is what makes the attribute look like it works; a fix that only
              * works in one engine is not a fix.
              *
              * Putting the words in `value` is the one thing every engine
              * agrees on: the option's value is what the browser puts in the
              * box, so the applicant sees words everywhere, and the slug is
              * this file's job rather than the browser's.
              */}
            <datalist id="fee-categories">
              {CATEGORIES.map((c) => (
                <option key={c.slug} value={c.label} />
              ))}
            </datalist>
            <div className="space-y-3">
              {lines.map((line) => {
                const cat = value.categories[line.id] ?? {
                  category: '',
                  gross_sales: '',
                  capitalization: '',
                  essentials: false,
                }
                return (
                  <div
                    key={line.id}
                    className="rounded-lg border border-input-border bg-royal-tint px-4 py-3.5"
                  >
                    <p className="mb-2.5 truncate text-sm font-semibold text-ink">{line.title}</p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="relative">
                        {line.category ? (
                          <DerivedTaxClass
                            line={line}
                            essentials={cat.essentials}
                            onEssentials={(next) => setCategory(line.id, { essentials: next })}
                          />
                        ) : (
                          <>
                        {/*
                          FieldLabel renders a span, so this input had a visible
                          label attached to nothing and a screen reader announced
                          the placeholder instead. htmlFor/id fixes that, and it
                          is an id rather than a wrapping <label> because the
                          explanation above has to be reachable by
                          aria-describedby, which needs the input addressable
                          anyway (WCAG 2.1 AA 1.3.1 / 3.3.2). The error joins the
                          description rather than the name: it belongs to what
                          the field is telling you, not to what it is called.
                        */}
                        <label htmlFor={`fee-category-${line.id}`} className="block">
                          <FieldLabel required>Revenue Code category</FieldLabel>
                        </label>
                        {/*
                          Reached only for 00000 "Other (not listed)" and for a
                          draft saved while this was asked of everybody. See the
                          derived block above for why.
                        */}
                        <input
                          id={`fee-category-${line.id}`}
                          list="fee-categories"
                          value={categoryShown(line.id, cat.category)}
                          onChange={(e) => typeCategory(line.id, e.target.value)}
                          onBlur={() => touch(`line:${line.id}:category`)}
                          // The API's own cap on fee_profile.lines.*.category.
                          maxLength={80}
                          placeholder="e.g. Retailer"
                          className={inputCls}
                          aria-invalid={Boolean(errorFor(`line:${line.id}:category`, cat.category))}
                          aria-describedby={
                            errorFor(`line:${line.id}:category`, cat.category)
                              ? `fee-category-${line.id}-error`
                              : undefined
                          }
                        />
                        {errorFor(`line:${line.id}:category`, cat.category) && (
                          <FieldError id={`fee-category-${line.id}-error`}>
                            {errorFor(`line:${line.id}:category`, cat.category)}
                          </FieldError>
                        )}
                          </>
                        )}
                      </div>
                      {isRenewal && (
                        <NumberField
                          label="Gross Sales, Preceding Year (₱)"
                          required={!value.no_gross_sales}
                          kind="money"
                          value={cat.gross_sales}
                          onChange={(next) => setCategory(line.id, { gross_sales: next })}
                          onBlur={() => touch(`line:${line.id}:gross_sales`)}
                          error={errorFor(`line:${line.id}:gross_sales`, cat.gross_sales)}
                          placeholder={
                            value.no_gross_sales ? 'Closed — you declared no gross sales' : '0.00'
                          }
                          locked={value.no_gross_sales}
                        />
                      )}
                      {/*
                        A per-line "Capitalization (₱)" was here, asked of every
                        new filing. It is one field now — Capital Investment, on
                        Business Operation — because the paper has one box and
                        two boxes for one quantity could disagree. `capitalization`
                        stays on `FeeCategoryDraft` so a draft saved with per-line
                        figures still loads; nothing writes it any more, and the
                        hydrate sums the old values into the single field.
                      */}
                    </div>
                  </div>
                )
              })}
              {lines.length === 0 && (
                <p className="text-sm text-ink-muted">
                  No lines of business selected yet. Add them in the Location &amp; Zoning section.
                </p>
              )}
            </div>
          </div>

          {isRenewal && (
            <div>
              <label className="flex cursor-pointer items-start gap-3 text-sm text-ink">
                <input
                  type="checkbox"
                  checked={value.no_gross_sales}
                  onChange={(e) => set('no_gross_sales', e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-royal"
                />
                <span className="font-semibold">
                  I have no gross sales to declare for the preceding year.
                </span>
              </label>
              {/*
                One line since 10 November 2026 (it was four). Its two facts
                stay: an officer then sets a Presumptive Income Level, and an
                unexplained zero can be denied.
              */}
              {value.no_gross_sales && (
                <div className="mt-2 rounded-lg border border-s-yellow bg-s-yellow-tint px-3 py-1.5 text-sm text-amber-800">
                  <span className="font-bold">Heads up:</span> an officer then sets a Presumptive
                  Income Level, and an unexplained zero can be denied.
                </div>
              )}
            </div>
          )}
        </div>
      </section>
      )}

      {/*
        ── "How You Want to Pay" is gone: nothing read the answer ────────────

        A Mode of Payment picker offered Annually or Quarterly, citing the
        Revenue Code's Sec. 2N instalment option, and wrote the choice to
        `applications.payment_mode`. Nothing in the system ever read it back.
        Not the fee engine, not the Tax Order of Payment, not the payment
        stage, not one fee rule — traced, and the column's only other readers
        were the wizard rehydrating its own state and the API validating the
        write.

        So an applicant could elect quarterly payment, be told regulatory fees
        were due with the first instalment, and then be handed a Tax Order of
        Payment for the full annual amount. A choice the system takes and then
        ignores is worse than no choice: it is a promise, and this one was
        never kept. Removed at the client's instruction, 16 September 2026.

        The instalment option is real and the Code does allow it. If BizTrack
        is to offer it, it is a feature of the fee engine, the TOP and the
        payment stage — not a radio button. `applications.payment_mode` is left
        on the table, unwritten, so rows filed while this existed keep what
        they recorded.
      */}

      {/*
        ── Section B's four figures (B1-B4) ──────────────────────────────────

        Drawn on the wizard's Business Operation step, because that is where the
        paper puts them: B1 Business Area, B2 Total No. of Employees with the
        male/female split, B3 No. of Employees Residing within LGU, B4 No. of
        Delivery Units.

        They are not repeated on the fee step. They feed the fee engine exactly
        as before — `buildFeeProfile` reads one `FeeProfileDraft` whichever step
        wrote it — so moving where they are ASKED changed no calculation.

        Storeys and the business flags stayed behind deliberately: neither is
        anywhere on MCG-BPLO-FO-001, and putting them under a heading that says
        "Business Operation" would claim the paper asks for them.
      */}
      {onPaper && hasBusiness && (
        <section>
          {/*
            ── The four employee counts are ONE question ─────────────────────

            They were four boxes in a two-column grid, in source order, and the
            grid put "Number of Employees" beside "Business Area (sqm)" — two
            unrelated figures reading as a pair — while the three counts that
            ACTUALLY belong with it were spread down the next two rows, the
            total separated from its own breakdown by a floor area and a
            sentence. "Employees Residing in Malabon" also sat alone against an
            empty cell, which reads as a missing field rather than a deliberate
            one.

            They are one question with one arithmetic rule: male + female must
            EQUAL the total, and those residing in Malabon cannot exceed it.
            Both are enforced in feeProfileIssues, and a layout that scatters
            the operands makes its own error message — "these must add up to
            your total of 4" — point at a box that may be off-screen.

            So the total leads and the breakdown sits under it, inside a real
            <fieldset> with a <legend> rather than a styled div: the legend is
            what makes a screen reader announce "Employees, Number of Male
            Employees" instead of the label alone, and that is the only thing
            that conveys the grouping to somebody who cannot see the border.
            Same pattern as the amendment blocks in ApplyWizard.

            Every label says "Number of" at the client's instruction, so each
            one states what it counts without depending on the legend above it —
            which matters on the review sheet and the officer's screen, where
            these values are printed away from this grouping.
          */}
          {/*
            ── One grid, 6 October 2026 ─────────────────────────────────────

            The same twelve columns as Business Information's section A, and
            for the same complaint — Ken: the section looked uneven and messy.
            It was one wrapping flex row in which each figure was as wide as
            its answer and each group grew to whatever was left, so item 3
            floated at the right edge with a short box, item 4 was a grey band
            across the page with two small boxes far apart in it, and nothing
            in one row lined up with the row below.

            Quarters from 48rem of SHEET width (`@container`), halves from
            36rem, one column below. The quarters start lower than section A's
            56rem because nothing here is wider than a count: A waits for room
            for the mobile number's four boxes, and these labels fit a quarter
            at 48rem. In quarters item 2's three counts sit on the same column
            lines as item 4's two below them; every box fills its column.

            `field-grid` keeps a row level whatever its labels wrap to, as in
            section A: labels start on one line, boxes sit on another (it was
            `items-end`, which levelled only the boxes — 19 October 2026). The groups are framed the way section A frames
            items 15-17 — a border drawn out in the gutters, no fill — so the
            boxes inside stay on the section's column lines. `gap-y-7` rather
            than A's `gap-y-4` because the two frames sit one above the other
            here: each reaches 8px into the gap, so at 16px their borders met.
          */}
          <div className="@container field-grid grid grid-cols-12 gap-x-5 gap-y-7">
            {/*
              ── Sized by the answer, not the label (20 October 2026) ─────────

              Client: *"No. of Employees Residing within Malabon's answer surely
              isn't that long, so why that big of a text box? … fix them to
              MAXIMIZE SPACE."* Items 1-4 are all counts or an area — a few
              digits each — so they share ONE row on a wide sheet: a sixth for
              each single box, a third for each pair. Two thirds of the sheet
              on the middle width, so a pair keeps both boxes side by side.
            */}
            <NumberField
              className="col-span-12 @xl:col-span-4 @3xl:col-span-2"
              box="w-full"
              label={OPERATION_LABELS.floor_area_sqm}
              required
              kind="area"
              value={value.floor_area_sqm}
              onChange={(next) => set('floor_area_sqm', next)}
              onBlur={() => touch('floor_area_sqm')}
              error={errorFor('floor_area_sqm', value.floor_area_sqm)}
              placeholder="e.g. 45"
            />
            {/*
              No. of Storeys, beside the area it describes (client, 10
              November 2026: "ask once, lock everywhere"). The CPDD, BFP and
              OBO sheets show this answer read-only. A sixth of the row like
              item 1, so on a wide sheet item 4 moves to a row of its own.
            */}
            <NumberField
              className="col-span-12 @xl:col-span-4 @3xl:col-span-2"
              box="w-full"
              label={OPERATION_LABELS.storeys}
              required
              kind="count"
              value={value.storeys}
              onChange={(next) => set('storeys', next)}
              onBlur={() => touch('storeys')}
              error={errorFor('storeys', value.storeys)}
              placeholder="1 to 200"
            />

            {/*
              ── One number per paper item ────────────────────────────────────

              The numbers were on the FIELD labels, so items 2 and 4 printed
              theirs once per box — "2. Number of Male Employees" beside "2.
              Number of Female Employees", and "4." twice over on the delivery
              counts. The client asked for each number to appear once.

              So a paper item that is several boxes is now a GROUP, and the group
              carries the number. Inside it each box still says in full what it
              counts — "No. of Male Employees", not "Male" — because the client
              asked for "number of" before every kind of employee (checklist,
              Apply for Permit 5). Item 3 is its own box on the paper and stays
              its own field here.

              The boxes are lettered under the group's number — 2a and 2b, 4a
              and 4b — since 19 October 2026: the still-needed line and Review
              name boxes, not groups, and printed "2." twice. Client: "to avoid
              repetition of numbers, you may put 2a, 2b, etc. instead. APPLY
              that number scheming to the application form itself too." The
              derived total stays unlettered; it is not asked. The words come
              from OPERATION_LABELS (formLabels.ts), shared with those lists.

              A visible heading plus an sr-only <legend>, rather than a visible
              legend: a legend is laid out inside the fieldset's top border and
              cut into it on a rounded, filled box — tried, and it looked wrong.
              The legend still has to exist, because a <fieldset> without one
              conveys no grouping to a screen reader at all.
            */}
            <fieldset className="relative col-span-12 min-w-0 @xl:col-span-8 @3xl:col-span-4">
              <legend className="sr-only">Total number of employees</legend>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-x-2.5 -inset-y-2 rounded-xl border border-line"
              />
              {/*
                The total rides on the heading instead of a grey box of its own:
                it is never typed, and the box cost a third of the row (20
                October 2026, the space pass above).
              */}
              <p aria-hidden className="mb-1.5 text-[13px] font-semibold leading-snug text-ink">
                {OPERATION_LABELS.employees}
                <span className="font-normal text-ink-secondary">
                  : {totalEmployees(value.male_employees, value.female_employees) || '—'}
                </span>
              </p>

            {/*
              MCG-CENRO-FO-001 prints "TOTAL NO. OF EMPLOYEES: MALE ___ FEMALE
              ___", so the two halves ARE the total — which is why they must add
              up to it below rather than merely not exceed it.
            */}
              <div className="grid grid-cols-2 items-end gap-x-5 gap-y-4">
                <NumberField
                  box="w-full"
                  label={OPERATION_LABELS.male_employees}
                  required
                  kind="count"
                  value={value.male_employees}
                  onChange={(next) => setEmployeeHalf('male_employees', next)}
                  onBlur={() => touch('male_employees')}
                  error={errorFor('male_employees', value.male_employees)}
                />
                <NumberField
                  box="w-full"
                  label={OPERATION_LABELS.female_employees}
                  required
                  kind="count"
                  value={value.female_employees}
                  onChange={(next) => setEmployeeHalf('female_employees', next)}
                  onBlur={() => touch('female_employees')}
                  error={errorFor('female_employees', value.female_employees)}
                />
              </div>
              {/*
                Off the page, not deleted. On it, it explained in prose what the
                boxes demonstrate — type 1 and 1, watch 2 appear in a grey box
                that will not take a keystroke. Somebody who cannot see that
                still needs telling, and the total is `aria-readonly` with no
                reason attached, so this is what carries the reason. Same
                treatment as the sole proprietor's officer box.
              */}
              <p className="sr-only">The total adds itself up from the two counts.</p>
            </fieldset>

            {/* Item 3 is its own box on the paper, so it is its own field here. */}
            <NumberField
              className="col-span-12 @xl:col-span-4 @3xl:col-span-2"
              box="w-full"
              label={OPERATION_LABELS.employees_in_lgu}
              required
              kind="count"
              value={value.employees_in_lgu}
              onChange={(next) => set('employees_in_lgu', next)}
              onBlur={() => touch('employees_in_lgu')}
              error={errorFor('employees_in_lgu', value.employees_in_lgu)}
            />

            {/*
              ── Item 4 is one box on the paper and two here, on purpose ──────

              The client asked why. Because the Revenue Code taxes the two kinds
              at different rates and a single number cannot be assessed:

                biztax.delivery_vehicle_motorized  Sec. 2I.01  P750.00 per unit
                biztax.delivery_vehicle_other      Sec. 2I.01  P100.00 per unit

              The paper gets away with one box because a clerk asks which kind at
              the counter and writes the tax in by hand. BizTrack computes it, so
              it has to know. Same reason the tax step exists at all.

              Grouped under one number, with the rates stated, so the split reads
              as the ordinance's doing rather than as the form asking twice.
            */}
            <fieldset className="relative col-span-12 min-w-0 @xl:col-span-8 @3xl:col-span-4">
              {/*
                Optional, both boxes — most of these businesses deliver
                nothing, and `feeProfileIssues` checks the two counts only for
                being whole numbers when filled. Said ONCE, on the group's own
                heading and in its legend, rather than after each box: two
                "(optional)"s side by side under one heading is the stacked
                restatement AGENTS.md 6.4 warns against (client, 17 October
                2026: "(optional)" on every optional field).
              */}
              <legend className="sr-only">Number of delivery units (optional)</legend>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-x-2.5 -inset-y-2 rounded-xl border border-line"
              />
              <p aria-hidden className="mb-1.5 text-[13px] font-semibold leading-snug text-ink">
                {OPERATION_LABELS.delivery_units}
                <OptionalTag />
              </p>
              <div className="grid grid-cols-2 items-end gap-x-5 gap-y-4">
                <NumberField
                  box="w-full"
                  label={OPERATION_LABELS.delivery_vehicles_motorized}
                  hint="truck, van, motor vehicle"
                  kind="count"
                  value={value.delivery_vehicles_motorized}
                  onChange={(next) => set('delivery_vehicles_motorized', next)}
                  onBlur={() => touch('delivery_vehicles_motorized')}
                  error={errorFor('delivery_vehicles_motorized', value.delivery_vehicles_motorized)}
                  placeholder="0"
                />
                <NumberField
                  box="w-full"
                  label={OPERATION_LABELS.delivery_vehicles_other}
                  hint="pedicab, cart"
                  kind="count"
                  value={value.delivery_vehicles_other}
                  onChange={(next) => set('delivery_vehicles_other', next)}
                  onBlur={() => touch('delivery_vehicles_other')}
                  error={errorFor('delivery_vehicles_other', value.delivery_vehicles_other)}
                  placeholder="0"
                />
              </div>
            </fieldset>
          </div>
        </section>
      )}

      {/*
        ── What is NOT on the paper ──────────────────────────────────────────

        The business flags. They drive Revenue Code rules but do not appear on
        MCG-BPLO-FO-001, so they do not belong under the Business Operation
        heading.

        The storey count is not on that paper either, and is asked anyway,
        beside item 1 (client, 10 November 2026: "ask once, lock
        everywhere"). It left this step on 16 September 2026 because it priced
        nothing, and the CPDD, BFP and OBO sheets then each asked it for
        themselves. Now this is the one place it is asked, required, and the
        three sheets show the answer locked.
      */}
      {onExtras && hasBusiness && (
        /* Three across on a wide sheet, two between (was two at most): the
           compact pass, 10 November 2026. By the sheet's width, as the form
           grids are, since the review step draws this narrower. */
        <section className="@container">
          <div>
            <FieldLabel optional>Which of these apply to your business?</FieldLabel>
            <div className="grid gap-2 @xl:grid-cols-2 @4xl:grid-cols-3">
              {BUSINESS_FLAGS.map((f) => (
                <FlagCheckbox
                  key={f.value}
                  flag={f}
                  checked={value.flags.includes(f.value)}
                  onToggle={() => toggleFlag(f.value)}
                />
              ))}
            </div>
          </div>
          {/*
            ── The signboard's area, under the tick that asks for it ──────────

            The tick says it adds the signage fee, and the fee is ₱25 per
            sq. m. or fraction of the sign (Sec. 3Z.01(1)), so the tick alone
            could not price it: no screen asked the area, and the Tax Order
            came out without the line (manuscript TC013, 14 December 2026).
            Shown only while the box is ticked, required then, and the
            section grid's `short` cell, as an area is a few digits.
          */}
          {value.flags.includes('has_signage') && (
            <div className={`${formGridCls} mt-3`}>
              <NumberField
                className={formCell.short}
                box="w-full"
                label={OPERATION_LABELS.sign_billboard_sqm}
                required
                kind="area"
                value={value.sign_billboard_sqm}
                onChange={(next) => set('sign_billboard_sqm', next)}
                onBlur={() => touch('sign_billboard_sqm')}
                error={errorFor('sign_billboard_sqm', value.sign_billboard_sqm)}
              />
            </div>
          )}
        </section>
      )}

      {/*
        ── Occupancy Details is gone, and it never once rendered ─────────────

        An "Occupancy Details" section asked for the Occupancy Group, and then
        either a Floor Area or a Construction Cost depending on the group. It
        was gated on `hasOccupancy`, which reads `permitCodes` — and both mount
        points pass `[BUSINESS_PERMIT_CODE]`, hardcoded, since the clearances
        left the wizard. So the gate has been false for every applicant since,
        and not one of these three boxes has ever been drawn.

        Which means the occupancy fee could never be computed either: three
        rules in occupancy.json price on `construction_cost` and fifteen
        mention `occupancy_group`, and nothing anywhere collects either one.
        That was logged rather than fixed at the client's decision, and the
        decision to stop asking the fee questions here settles it — dead code
        is not a fee input worth keeping.

        `occupancy_group` and `construction_cost` stay on the draft type:
        drafts saved while this section existed still carry those keys, and
        hydrating one must not throw. Nothing writes them now. The option list
        did NOT stay — an unused select's worth of constants beside a deleted
        field is an invitation to wire it back up without finding out why it
        went.

        The Floor Area box here was also a second way to ask paper item B1,
        which Business Operation asks as "Business Area (sq. m.)" into the same
        `floor_area_sqm` key. One quantity, one box.
      */}

      {/*
        ── Stalls, for a business that OPERATES a market ──────────────────────

        Drawn off the declared Revenue Code category, not off a permit type.
        This was gated on the MARKET permit until 6 September 2026, which asked
        the stall TENANT how many stalls they ran and never asked the market
        LANDLORD at all — and it is the landlord whose business permit and
        garbage fee are priced per stall. See STALL_PRICED_CATEGORIES.
      */}
      {onExtras && showStallCount && (
        <section>
          <h2 className="text-[15px] font-bold text-ink">Market Stall Details</h2>
          {/* The section grid, a count's `short` cell (10 November 2026). */}
          <div className={`${formGridCls} mt-3`}>
            <NumberField
              className={formCell.short}
              box="w-full"
              label="Number of Stalls"
              required
              kind="count"
              value={value.stall_count}
              onChange={(next) => set('stall_count', next)}
              onBlur={() => touch('stall_count')}
              error={errorFor('stall_count', value.stall_count)}
            />
          </div>
        </section>
      )}
    </div>
  )
}
