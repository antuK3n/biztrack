import {
  forwardRef,
  Fragment,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { COMMON_PSIC_CODES, OTHER_PSIC_CODE, psicSection, psicSectionRank } from '../lib/psic'
import { ml } from '../lib/resources'
import type { PsicCode, PsicSuggestion } from '../lib/types'
import { useAuth } from '../stores/auth'
import { FieldLabel, inputCls } from './ui/Proto'
import { CheckIcon, SearchIcon } from './icons'

/** The endpoint refuses shorter text (`min:3`), so the picker does not ask. */
const SUGGEST_MIN_LENGTH = 3

/**
 * The model's "likely match" band. Only the top suggestion is tagged, and
 * only from here up: a tag on a 0.3 guess would tell the applicant to trust
 * it. The model's probabilities sum to 1, so at most one code can reach 0.6.
 */
const LIKELY_MATCH = 0.6

/**
 * The one control for choosing a PSIC line of business.
 *
 * ── Why this is a component and not a second dropdown ────────────────────
 *
 * It was written inside `LinesStep`, and when the amendment form needed the
 * same question asked it got a plain `<select>` of all 135 trades instead — no
 * search, no "most common" head start, no section headings, on a list where
 * "sale" alone matches 48 titles. Client, 21 September 2026: *"if you will
 * have to copy something, make sure you do the copy properly."*
 *
 * The proper copy is no copy. The markup below is the original, moved rather
 * than retyped — a reconstruction from memory had already drifted in a dozen
 * small ways (icon size, placeholder, the empty-result wording) and two
 * controls that are ALMOST the same are worse than one that is obviously
 * shared.
 *
 * What a CALLER owns is what it does with the answer, which is genuinely
 * different on the two screens: a new application writes a line with a
 * capitalisation, an amendment records a requested change. What lives HERE is
 * everything about finding a trade.
 *
 * ── "Other (not listed)" is deliberately not offered ─────────────────────
 *
 * It looked like a kindness and behaved like a hole. Picking it stored the
 * catch-all row (code 00000) with a NULL `category`, and 35 of the 36
 * business-tax rules match on `business_category` — so a line filed under
 * Other matched none of them and was assessed no business tax at all. It also
 * came back from Location Insights as unclassifiable, so that applicant got no
 * nearby-trade figures either.
 *
 * 135 codes is enough to find a trade in, and the search is there to find it
 * with. A trade genuinely missing is a gap in the reference data to fix at the
 * source, not something to let an applicant type into a box nothing downstream
 * can read. Rows already filed under it still RENDER wherever a caller shows
 * the current answer — a renewal or a reopened draft can arrive holding one —
 * they just cannot be chosen again.
 */
export interface PsicPickerHandle {
  /** Open the list with the caret already in the search box. */
  reopen: () => void
}

export const PsicPicker = forwardRef<
  PsicPickerHandle,
  {
    codes: PsicCode[]
    /** The trade chosen, or null while the question is unanswered. */
    chosenId: number | null
    onPick: (code: PsicCode) => void
    /** The field's own name, which is what a screen reader announces. */
    label: string
    /**
     * The field's name while the classification assistant is on, when the
     * caller has one. `label` stays the name while it is off, because an
     * invitation to describe the business would promise something a title
     * search cannot do.
     */
    describeLabel?: string
    required?: boolean
    /** Distinct per instance, so two pickers on one page keep their labels. */
    inputId?: string
  }
>(function PsicPicker(
  { codes, chosenId, onPick, label, describeLabel, required = false, inputId = 'psic-search' },
  ref,
) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)

  /*
   * ── The Smart Business Classification Assistant ─────────────────────────
   *
   * The title search below only finds a trade whose OFFICIAL title contains
   * what was typed, so "karinderya", "bigasan" or "ukay-ukay" found nothing.
   * The assistant reads the same box as a description in the applicant's own
   * words and asks the trained model for the three closest codes. It
   * suggests; the applicant still picks.
   *
   * Whether it is on is the server's `ml.psic_suggestions` switch, read off
   * the session (`psic_suggestions` on /auth/me) so the field can say what it
   * does before anything is typed. Off, nothing is asked and the picker is
   * the title search it was before the assistant existed.
   *
   * Debounced so a word typed letter by letter is one request, and a reply
   * that arrives after the text changed is dropped rather than shown against
   * the newer text. A failed request shows no suggestions and leaves the
   * search working exactly as before.
   */
  const suggestionsOn = useAuth((s) => s.user?.psic_suggestions === true)
  const [answered, setAnswered] = useState<{ q: string; rows: PsicSuggestion[] }>({
    q: '',
    rows: [],
  })
  useEffect(() => {
    const q = query.trim()
    if (!suggestionsOn || q.length < SUGGEST_MIN_LENGTH) return
    let current = true
    const timer = window.setTimeout(() => {
      ml.psicSuggestions(q)
        .then((rows) => {
          if (current) setAnswered({ q, rows })
        })
        .catch(() => {
          if (current) setAnswered({ q, rows: [] })
        })
    }, 250)

    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [query, suggestionsOn])
  const trimmed = query.trim()
  // Only the answer to the text now in the box is shown: suggestions for what
  // was typed a moment ago are never relabelled as this text's. `settled` is
  // also what "loading has finished" means for the no-match line below.
  const settled = answered.q === trimmed
  const suggestions = suggestionsOn && settled ? answered.rows : []
  /*
   * The row the keyboard is on, by trade id rather than position, so a reply
   * that lands while the applicant is arrowing through the list does not move
   * them. Null means "not moved yet": the top row is then active, so Enter
   * picks the best match. Not with the box empty, though, where the top row
   * is only the first of the "Most common" list and no match at all.
   */
  const [active, setActive] = useState<number | null>(null)
  /*
   * The "Change" control below a caller's own summary reopens the list, so it
   * has to put the caret where the applicant is about to type. Opening without
   * moving focus leaves a keyboard user staring at a list they are not in.
   */
  const search = useRef<HTMLInputElement>(null)

  useImperativeHandle(ref, () => ({
    reopen() {
      setQuery('')
      setActive(null)
      setOpen(true)
      search.current?.focus()
    },
  }))

  /*
   * ── Every trade is reachable, and nothing is cut in silence ─────────────
   *
   * Two caps used to stand between an applicant and the list. With the box
   * empty they saw the eight-code shortlist and nothing else, so browsing
   * could not reach trade nine of 135. With a query typed the matches were
   * sliced to 25 and the slice was never mentioned — "sale" matches 48 titles,
   * so twenty-three real trades were dropped off the bottom with no sign they
   * had existed, and an applicant whose trade was among them concluded it was
   * not on the list.
   *
   * `commonCount` is where the "Most common" heading is drawn, and it is 0
   * while searching: relevance, not familiarity, orders a search result.
   */
  const { results, commonCount, total } = useMemo(() => {
    const q = query.trim().toLowerCase()
    const listed = codes.filter((c) => c.code !== OTHER_PSIC_CODE)

    if (q) {
      /*
       * Grouped while searching too. The filter is a substring test, so the
       * order it returns is the reference table's and not a score — sorting by
       * section replaces an arbitrary order with a navigable one and loses no
       * relevance, because there was none to lose.
       */
      const matches = listed
        .filter((c) => c.title.toLowerCase().includes(q) || c.code.includes(q))
        .sort((a, b) => {
          const rank = psicSectionRank(psicSection(a.code)) - psicSectionRank(psicSection(b.code))

          return rank !== 0 ? rank : a.title.localeCompare(b.title)
        })

      return { results: matches, commonCount: 0, total: listed.length }
    }

    const common = COMMON_PSIC_CODES.map((code) => listed.find((c) => c.code === code)).filter(
      (c): c is PsicCode => c !== undefined,
    )
    const promoted = new Set(common.map((c) => c.id))

    /*
     * The rest ordered by SECTION so they can carry headings. A heading can
     * only be drawn where the subject actually changes, so the grouping has to
     * exist in the data before it can exist on the screen. Title within
     * section, so each run under a heading is alphabetical and skimmable.
     */
    const rest = listed
      .filter((c) => !promoted.has(c.id))
      .sort((a, b) => {
        const rank = psicSectionRank(psicSection(a.code)) - psicSectionRank(psicSection(b.code))

        return rank !== 0 ? rank : a.title.localeCompare(b.title)
      })

    return { results: [...common, ...rest], commonCount: common.length, total: listed.length }
  }, [codes, query])

  /*
   * ── Suggestions are rows of the list, not a section above it ────────────
   *
   * They used to sit under a small grey "Suggested for …" heading above the
   * title matches, with a note under it when no title matched. Testers read
   * that heading as a section title and never saw it as something to click,
   * and the field's label asked them to "search", so a description was not
   * what they typed. A separate "Describe your business" box was tried and
   * rejected by the owner: one field, two ways of reading it.
   *
   * So each suggestion is a normal row, drawn and chosen exactly like a title
   * match, at the top of the same list, saying why it is there (matches
   * “karinderya”) and, for the top one in the likely band, "Best match".
   * A code that is both suggested and a title match is shown once, as the
   * suggestion, so one trade is never two radios in one group.
   */
  const suggested = suggestions.flatMap((s) => {
    const code = codes.find((c) => c.id === s.id)
    return code && code.code !== OTHER_PSIC_CODE ? [{ code, confidence: s.confidence }] : []
  })
  const suggestedIds = new Set(suggested.map((s) => s.code.id))
  const official = results.filter((c) => !suggestedIds.has(c.id))
  // One list for the keyboard: suggestions, then the title matches.
  const options = [...suggested.map((s) => s.code), ...official]
  const activeId =
    active !== null && options.some((c) => c.id === active)
      ? active
      : trimmed !== ''
        ? (options[0]?.id ?? null)
        : null

  /*
   * What the list says when it has no rows. With the assistant on, a
   * description matching nothing is told so only once the model has
   * answered: said while the request is in flight, it would flash on every
   * word typed. Off, the title search's own advice stands as it was.
   */
  const emptyMessage =
    options.length > 0
      ? null
      : !suggestionsOn
        ? 'plain'
        : trimmed.length >= SUGGEST_MIN_LENGTH && settled
          ? 'describe'
          : null

  /*
   * Closes on a click elsewhere and on Escape. The list used to be permanently
   * open, which pushed everything below it off the screen.
   */
  useEffect(() => {
    if (!open) return

    function onPointerDown(e: PointerEvent) {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  /*
   * Choosing a different trade REPLACES the current one. Re-picking the trade
   * already chosen is not a change and must not read as one.
   */
  function toggle(code: PsicCode) {
    if (code.id === chosenId) return
    onPick(code)
    setOpen(false)
  }

  const optionId = (id: number) => `${inputId}-option-${id}`

  /*
   * The combobox keys. Focus stays in the box, so the applicant can keep
   * typing, and `aria-activedescendant` tells a screen reader which row the
   * arrows are on. Enter takes the active row, which until the arrows move is
   * the top one: type "karinderya", press Enter, done.
   */
  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        return
      }
      if (options.length === 0) return
      const at = activeId === null ? -1 : options.findIndex((c) => c.id === activeId)
      const next =
        e.key === 'ArrowDown' ? Math.min(at + 1, options.length - 1) : Math.max(at - 1, 0)
      setActive(options[next].id)
      document.getElementById(optionId(options[next].id))?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter' && open && activeId !== null) {
      const code = options.find((c) => c.id === activeId)
      if (code) {
        e.preventDefault()
        toggle(code)
      }
    }
  }

  /*
   * One row, for a suggestion and a title match alike, so the two cannot
   * drift apart in look or in what a click does. `detail` is the line under
   * the title; `tag` sits beside the title and wraps under it on a narrow
   * screen rather than squeezing it.
   */
  function optionRow(code: PsicCode, detail: ReactNode, tag?: ReactNode) {
    const selected = code.id === chosenId
    const isActive = code.id === activeId
    return (
      <button
        id={optionId(code.id)}
        type="button"
        onClick={() => toggle(code)}
        // Pointer and keyboard share one highlight, so there are never two.
        onMouseMove={() => setActive(code.id)}
        /*
         * radio, not aria-pressed: these are exclusive
         * answers to one question now, and `aria-pressed`
         * would announce 134 independent switches.
         */
        role="radio"
        aria-checked={selected}
        className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors ${
          isActive ? 'bg-royal-tint' : selected ? 'bg-input' : ''
        }`}
      >
        <span
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-sm border ${
            selected ? 'border-royal bg-royal text-white' : 'border-input-border bg-white'
          }`}
        >
          {selected && <CheckIcon size={13} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="min-w-0 text-sm font-medium text-ink">{code.title}</span>
            {tag}
          </span>
          <span className="tnum block text-xs text-ink-secondary">{detail}</span>
        </span>
      </button>
    )
  }

  const chosenCode = codes.find((c) => c.id === chosenId)
  const showList = open && (chosenCode !== undefined || options.length > 0 || emptyMessage !== null)

  /* relative: the results hang over what follows instead of shoving it down. */
  return (
    <div ref={box} className="relative">
      <label htmlFor={inputId} className="block">
        {/*
         * The instruction is in the field's own name, where it cannot be
         * scrolled past, rather than only in help text above it. This is
         * the label a screen reader announces on arriving in the box.
         *
         * With the assistant on, the name says the box takes a description
         * ("Type your trade or describe your business…"): it used to say
         * "Search for the one line…", and testers searched for official
         * titles and never found out that "karinderya" would do. "One" is
         * still said, by the step's own hint above ("Choose one.").
         */}
        <FieldLabel required={required}>
          {suggestionsOn && describeLabel ? describeLabel : label}
        </FieldLabel>
      </label>
      <div className="relative">
        <SearchIcon
          size={18}
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-secondary"
        />
        <input
          id={inputId}
          ref={search}
          role="combobox"
          aria-expanded={showList}
          aria-controls={`${inputId}-results`}
          aria-autocomplete="list"
          aria-activedescendant={showList && activeId !== null ? optionId(activeId) : undefined}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value)
            // New text, new list: back to its top row, scrolled into view.
            setActive(null)
            list.current?.scrollTo({ top: 0 })
            setOpen(true)
          }}
          onKeyDown={onKeyDown}
          placeholder="Trade name, or what you sell or do"
          className={`${inputCls} pl-10`}
        />
      </div>

      {showList && (
        /*
         * z-[1100] rather than a small z-index because the map sits directly
         * below this and Leaflet builds its own stacking world: tile and
         * marker panes at 200-600, controls at 1000. At z-20 the list
         * rendered *under* the map — the results were sliced in half and the
         * panel's white showed through beneath it, which read as a layout bug
         * rather than a dropdown.
         */
        <div className="absolute z-[1100] mt-1 w-full overflow-hidden rounded-lg border border-input-border bg-white shadow-lg">
          {/*
           * ── Item 104a · the confirmation you can actually see ──────────
           *
           * "The selected line of business does not reflect after choosing."
           * It did reflect — in two places the applicant could not see. The
           * row's checkbox ticks inside a list they are still reading, and
           * the "Selected (N)" panel is directly BELOW this dropdown, which
           * is absolutely positioned and up to 16rem tall and therefore
           * sitting on top of it. `document.elementFromPoint` over the
           * "Selected (1)" heading returns a result row, not the heading: at
           * the moment of the click the only confirmation on screen was a
           * 20px tick inside a list of identical rows.
           *
           * So the confirmation is put where the eye already is — pinned to
           * the top of the open list, against the tinted background, naming
           * what is now selected. It cannot be covered by the dropdown
           * because it is part of it, and it needs no scrolling because it
           * is directly under the box being typed in.
           *
           * The panel below takes over the moment the list closes.
           *
           * It reads "Your line of business is X" and NOT "Selected (1)":
           * a running count is what a shopping basket says, and the only
           * reason to print one is that the number can change. It cannot.
           * Reopening this list to pick again is a correction, and the
           * wording says so — "picking another replaces it" — so nobody
           * arrives at a second trade expecting it to be added.
           */}
          {chosenCode && (
            <p className="border-b border-line bg-royal-tint px-4 py-2.5 text-xs font-semibold text-royal">
              <span className="mr-1.5 inline-flex h-4 w-4 translate-y-0.5 items-center justify-center rounded-sm bg-royal text-white">
                <CheckIcon size={11} />
              </span>
              Your line of business is{' '}
              <span className="font-normal text-ink">{chosenCode.title}</span>
              <span className="font-normal text-ink-secondary">
                {' '}
                — picking another replaces it.
              </span>
            </p>
          )}

          <ul
            ref={list}
            id={`${inputId}-results`}
            // The rows are radios now, so the list that holds them has to say
            // so — otherwise a screen reader meets a radio with no group.
            role="radiogroup"
            aria-label="Line of business"
            className="max-h-64 divide-y divide-line overflow-y-auto"
          >
            {suggested.map(({ code, confidence }, index) => (
              <li
                key={`suggested-${code.id}`}
                /*
                 * The divider: a heavier rule under the last suggestion,
                 * where the title matches begin. Drawn only when some
                 * follow, so a lone suggestion does not end on a stripe.
                 */
                className={
                  index === suggested.length - 1 && official.length > 0
                    ? 'border-b-2 border-line-strong'
                    : undefined
                }
              >
                {optionRow(
                  code,
                  <>
                    PSIC {code.code} · matches “{trimmed}”
                  </>,
                  index === 0 && confidence >= LIKELY_MATCH ? (
                    <span className="shrink-0 rounded-full border border-royal/30 bg-white px-2 py-px text-[11px] font-semibold leading-4 text-royal">
                      Best match
                    </span>
                  ) : undefined,
                )}
              </li>
            ))}

            {emptyMessage === 'describe' && (
              <li className="px-4 py-4 text-sm text-ink-secondary">
                No close match. Try what you sell or do, e.g. rice meals, school supplies.
              </li>
            )}
            {emptyMessage === 'plain' && (
              <li className="px-4 py-4 text-sm text-ink-secondary">
                No trade matches “{trimmed}”. Try a plainer word — “food” rather than the dish,
                “retail” rather than the goods.
              </li>
            )}

            {official.map((code, index) => (
              <Fragment key={code.id}>
                {/*
                 * The shortlist is a head start, not a fence, so it says
                 * which it is and where it ends. Without the second
                 * heading the ninth row looks like more of the same and
                 * an applicant who has read eight stops reading.
                 */}
                {commonCount > 0 && index === 0 && (
                  <li className="bg-shell px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.1em] text-ink-secondary">
                    Most common
                  </li>
                )}
                {/*
                 * Item 6 — a heading wherever the SECTION changes, so the
                 * 127 trades past the shortlist are skimmed rather than
                 * read.
                 *
                 * "All other trades (127)" used to stand here alone, and
                 * naming the size of a list is not the same as making it
                 * navigable: it told the applicant exactly how much
                 * scrolling was ahead and nothing about where to stop.
                 *
                 * Drawn on CHANGE rather than by slicing the array into
                 * groups, because the rows are one radiogroup and the
                 * index each row reports is its position in it. Splitting
                 * the list into per-section arrays would restart that
                 * count in every group and break the radio semantics for
                 * the sake of tidier JSX.
                 *
                 * Drawn while searching too. `commonCount` is 0 then, so
                 * `index >= commonCount` is true from the first row and
                 * the whole result set is headed — which is the point,
                 * since a query like "sale" returns 48 rows and that is
                 * the wall this item exists to remove.
                 *
                 * Read off `official`, the title matches less any code
                 * already shown as a suggestion. Suggestions only exist
                 * while something is typed, when `commonCount` is 0, so
                 * the shortlist's count is never shifted by them.
                 */}
                {index >= commonCount &&
                  (index === commonCount ||
                    psicSection(official[index - 1].code) !== psicSection(code.code)) && (
                    <li className="bg-shell px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.1em] text-ink-secondary">
                      {psicSection(code.code)}
                    </li>
                  )}
                <li>{optionRow(code, <>PSIC {code.code}</>)}</li>
              </Fragment>
            ))}
          </ul>

          {/*
           * Item 104b — the count, stated. Nothing is cut any more, and
           * saying so is the half of the fix that stops an applicant giving
           * up: "8 shown" out of 135 with no total was indistinguishable
           * from "your trade is not on the list".
           *
           * It counts title matches, every one of which is on screen: a
           * title match also suggested is shown once, at the top, as the
           * suggestion. Suggestions whose titles do not contain the text
           * are extra rows the count does not claim.
           */}
          {results.length > 0 && (
            <p className="border-t border-line bg-white px-4 py-2 text-xs text-ink-secondary">
              {query.trim()
                ? `Showing all ${results.length} of ${total} trades matching “${query.trim()}”.`
                : `Showing all ${total} trades — the most common first. Scroll for the rest.`}
            </p>
          )}
        </div>
      )}
    </div>
  )
})

export default PsicPicker
