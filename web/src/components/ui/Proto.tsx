import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDownIcon, MailIcon } from '../icons'
import { BPLO_ENQUIRY } from '../../lib/nav'

/*
 * Shared prototype-fidelity primitives (docs/rehaul-spec.md).
 * Every rebuilt screen composes these so the app reads as ONE product.
 */

/**
 * Make a dialog usable from the keyboard (WCAG 2.1 AA — 2.1.2 No Keyboard Trap,
 * 2.4.3 Focus Order). Point `panelRef` at the dialog panel and pass whatever
 * closes it. Three things it does:
 *
 *  - moves focus into the dialog on open, and back to whatever opened it on
 *    close, so the reading position is never lost;
 *  - closes on Escape, matching every other dialog the user has ever met;
 *  - cycles Tab inside the dialog instead of walking out into the dead page.
 *
 * Extracted from ProtoModal because two hand-rolled overlays — the officer
 * Details sheet and the Owner Status history — reimplemented the markup without
 * any of this. Both opened with focus still on the button behind the overlay,
 * ignored Escape, and let Tab walk out into a page the user could no longer see.
 * `initialFocusRef` picks the control to land on; the panel itself is the
 * fallback for a dialog whose only control is its Close button.
 */
export function useDialogKeyboard(
  panelRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
) {
  // Read through a ref so a handler recreated on every render does not tear the
  // listener down and re-run the focus move under it.
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    // Captured now, not read in the cleanup: by teardown the ref has already
    // been nulled, so focus would never come back.
    const panel = panelRef.current
    const target = initialFocusRef?.current ?? panel
    if (target) {
      // A panel is not focusable by default; make it so for this one move.
      if (target === panel && !panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1')
      target.focus()
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab') return

      const focusable = panel?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      if (!focusable || focusable.length === 0) return

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement

      if (event.shiftKey && (active === first || !panel?.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !panel?.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      /*
       * Put the reader back where they were.
       *
       * The test used to be `panel.contains(document.activeElement)`, which never
       * once passed. This is a passive effect, so its cleanup runs *after* React
       * has detached the panel — the focused element is gone by then and the
       * browser has already reset focus to <body>. So the condition read false
       * every time and focus was silently dropped to the top of the document on
       * every dialog close, which is the same lost reading position the focus
       * trap exists to prevent.
       *
       * `body` (or nothing) is precisely the signature of focus falling off a
       * removed node. Anything else means the close did something deliberate with
       * focus — a confirm that navigates — and is left alone.
       */
      const active = document.activeElement
      const focusWasLost = !active || active === document.body
      if (focusWasLost || panel?.contains(active)) opener?.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}

/** Blue/red-header modal with the split Cancel/Confirm footer (PDF p18/p35/p47/p82). */
export function ProtoModal({
  title,
  tone = 'blue',
  children,
  cancelLabel = 'Cancel',
  confirmLabel = 'Proceed',
  onCancel,
  onConfirm,
  confirmDisabled,
  confirmDescribedBy,
  wide,
}: {
  title: string
  tone?: 'blue' | 'red' | 'green'
  children: ReactNode
  cancelLabel?: string
  confirmLabel?: string
  onCancel: () => void
  onConfirm?: () => void
  confirmDisabled?: boolean
  /*
   * The id of a line in the body that says why Confirm will not get you out of
   * here yet.
   *
   * For a dialog that asks a question the applicant MUST answer, `disabled` is
   * the wrong tool: a disabled button is skipped by the tab order, so the one
   * control that would explain the situation is the one a screen-reader user
   * never reaches, and a sighted user gets a greyed button with no stated
   * reason (WCAG 3.3.1/3.3.3 — identify the error and suggest the fix). So the
   * button stays reachable and pressable, and points at the sentence naming
   * what is still missing.
   */
  confirmDescribedBy?: string
  wide?: boolean
}) {
  const headerBg = tone === 'red' ? 'bg-s-red' : tone === 'green' ? 'bg-s-green' : 'bg-royal'
  const cancelBg = tone === 'red' ? 'bg-modal-cancel-red' : 'bg-modal-cancel'
  const confirmBg = tone === 'red' ? 'bg-modal-confirm-red' : 'bg-modal-confirm'
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement | null>(null)
  const cancelRef = useRef<HTMLButtonElement | null>(null)

  // Focus in on open, Escape to dismiss, Tab kept inside. See useDialogKeyboard.
  useDialogKeyboard(panelRef, onCancel, cancelRef)

  /*
   * `z-[2000] transform-gpu` rather than `z-50`, for two separate reasons that
   * both showed up as the Leaflet map on the zoning step painting straight
   * through this dialog:
   *
   *  - Leaflet's own stylesheet puts its panes and controls at z-index 200–1000,
   *    and `.leaflet-container` sets no z-index of its own, so those panes
   *    compete in the root stacking context and beat a z-50 overlay.
   *  - Its tile pane is 3D-transformed, which promotes it to a compositor layer.
   *    A layer is ordered by the compositor, not by paint order, so it drew over
   *    an overlay that had no layer of its own — hit-testing said the dialog was
   *    on top while the pixels said otherwise. `transform-gpu` gives the overlay
   *    its own layer so both agree.
   */
  return (
    <div className="fixed inset-0 z-[2000] flex transform-gpu items-center justify-center bg-black/40 p-4">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        /*
          A column capped at the window, whose body gives way and scrolls:
          with only the body capped (70vh), header + body + footer outgrew a
          short screen — a laptop zoomed to 250%, a phone on its side — and
          the overlay does not scroll, so the footer's two buttons, the only
          way out of the dialog, were below the bottom edge.
        */
        className={`flex max-h-full w-full ${wide ? 'max-w-2xl' : 'max-w-lg'} flex-col overflow-hidden rounded-md bg-white shadow-overlay`}
      >
        <h2 id={titleId} className={`${headerBg} shrink-0 px-5 py-3 text-base font-bold tracking-wide text-white`}>
          {title}
        </h2>
        <div className="max-h-[70vh] min-h-0 overflow-y-auto px-7 py-7 text-ink">{children}</div>
        <div className="grid shrink-0 grid-cols-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className={`${cancelBg} py-3.5 text-sm font-semibold text-ink underline underline-offset-2 hover:brightness-95`}
          >
            {cancelLabel}
          </button>
          {onConfirm ? (
            <button
              type="button"
              /*
               * `aria-disabled`, never the native attribute — the rule the
               * comment on confirmDescribedBy above already argues for, applied
               * to the prop that was still doing the opposite.
               *
               * A `disabled` button leaves the tab order, so a screen-reader
               * user never reaches the one control that would tell them the
               * dialog is waiting on something, and a sighted user gets a
               * greyed button with no stated reason (WCAG 3.3.1/3.3.3). This is
               * the confirm button of EVERY dialog in the app — Edit Profile,
               * Change Status, Deactivate, Reassign, Add officer — so it was
               * the same dead end on each of them.
               *
               * The guard moves into the handler. Playwright reads
               * aria-disabled as not-enabled, so a `.click()` on one still
               * times out and the tests that rely on that are unaffected.
               */
              onClick={() => {
                if (!confirmDisabled) onConfirm()
              }}
              aria-disabled={confirmDisabled || undefined}
              aria-describedby={confirmDescribedBy}
              className={`${confirmBg} py-3.5 text-sm font-semibold text-ink underline underline-offset-2 hover:brightness-95 aria-disabled:cursor-not-allowed aria-disabled:opacity-60`}
            >
              {confirmLabel}
            </button>
          ) : (
            <span className={`${confirmBg} opacity-40`} aria-hidden="true" />
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * Account restricted modal (p006) — red header, informational body, over a
 * red-tint footer. Purely informational as far as filing goes: 422s already
 * block that.
 *
 * A blacklisting only. A suspension had its own variant, naming the business
 * and its Reference ID, until 5 October 2026, when Ken took suspensions off
 * the account: *"business suspension should never affect the entirety of the
 * account."* A suspended business holds its own filings and raises nothing
 * here. Bringing the variant back means the server sending `kind: 'suspended'`
 * on the session's `restriction` again, and copy that says what it holds.
 *
 * The footer carries the appeal, not just the dismissal. The body has always
 * told the owner to get in touch if the restriction is wrong — and so does the
 * notification the LGU sends at the same moment, which ends "message the City
 * BPLO" — while the only control here was "Understood". An instruction with no
 * route is worse than none: the reader is told an appeal exists, goes looking,
 * finds nothing, and concludes the system is refusing them. A restriction stops
 * them filing anything, so this is the moment they most need a person.
 */
export function AccountRestrictedModal({
  covers,
  to,
  onClose,
}: {
  /** How many businesses the reader holds, for a bar that reaches all of them. */
  covers?: number
  /**
   * The conversation to open: the general enquiry, because the finding is
   * against the person and not against any one shopfront [client,
   * 30 September 2026].
   */
  to?: string
  onClose: () => void
}) {
  const title = 'Account Blacklisted'
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="alertdialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* A column capped at the window, as ProtoModal: the two paragraphs scroll on a short screen, the buttons stay. */}
      <div className="flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-md bg-white shadow-overlay">
        <div className="shrink-0 bg-s-red px-6 py-3.5 text-lg font-bold tracking-wide text-white">{title}</div>
        <div className="min-h-0 space-y-4 overflow-y-auto px-7 py-7 text-ink">
          {/*
            -- How far it reaches --------------------------------------------

            A blacklisting is about the account, and the old wording was true
            but silent about scope: somebody with three shops had no way to
            learn from this screen that all three were barred [client,
            27 September 2026].
          */}
          <p className="text-base leading-relaxed">
            This account has been blacklisted.{' '}
            {covers && covers > 1
              ? `All ${covers} of your businesses are barred from filing and renewing, and their permits are suspended.`
              : 'Your businesses are barred from filing and renewing, and their permits are suspended.'}
          </p>
          <p className="text-base leading-relaxed">
            {/*
              A destination, not "contact support". There is no support desk;
              there is a BPLO thread in this app, and the button below opens
              it. Naming the wrong door is the same as naming none.
            */}
            Until this is settled you can use <span className="font-bold">Messages</span> and your{' '}
            <span className="font-bold">notifications</span>, and nothing else. Message the City
            BPLO below to ask what is needed to have it lifted — your notifications carry the
            reason that was recorded.
          </p>
        </div>
        <div className="grid shrink-0 grid-cols-2">
          <button
            type="button"
            onClick={onClose}
            className="bg-modal-cancel-red py-3.5 text-sm font-semibold text-ink underline underline-offset-2 hover:brightness-95"
          >
            Understood
          </button>
          {/*
            A link, not a button that navigates: the destination is a page, so
            it belongs in the browser's own vocabulary — openable in a new tab,
            announced as a link, and reachable with the keys a reader already
            uses for one.
          */}
          <Link
            to={to ?? BPLO_ENQUIRY}
            onClick={onClose}
            className="flex items-center justify-center gap-2 bg-royal py-3.5 text-sm font-semibold text-white underline underline-offset-2 hover:bg-royal-hover"
          >
            <MailIcon size={17} aria-hidden="true" />
            Message the City BPLO
          </Link>
        </div>
      </div>
    </div>
  )
}

/** Round filter pills row (p20/p48/p61): active = white w/ royal outline text, inactive = royal. */
export function FilterPills<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
}) {
  return (
    <div className="flex flex-wrap gap-2.5">
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            /*
             * Solid means SELECTED, outlined means not.
             *
             * These were the other way round — the active pill white-outlined,
             * the rest solid royal — which reads as the opposite of what it
             * means. The client hit it on the status guide, where two of three
             * pills looked chosen: *"[the] Amendment [pill looked selected]"*
             * while the panel below was plainly showing the renewal.
             *
             * `aria-pressed` above was always right, so this was a defect for
             * sighted readers only — the worst shape for one, because nothing
             * in the accessibility tree contradicted it and no test could see
             * it. Flipped on 19 September 2026 across all nine FilterPills
             * sites at the client's request.
             */
            // 36px drawn, 44px to a finger (`tap-44`, index.css); the 10px gap
            // keeps wrapped rows' hit boxes apart.
            className={`tap-44 rounded-full border-2 border-royal px-5 py-1.5 text-sm font-semibold transition-colors ${
              active
                ? 'bg-royal text-white'
                : 'bg-white text-royal hover:bg-royal-tint'
            }`}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

const CHIP_TONES = {
  orange: 'bg-s-orange text-white',
  green: 'bg-s-green text-white',
  yellow: 'bg-s-yellow text-ink',
  red: 'bg-s-red text-white',
  gray: 'bg-line text-ink-secondary',
  // soft tints for table chips (super-admin p93/p99)
  /*
   * `tint-orange` completes the set. Its two colours already existed — the
   * tint, and the darkened `s-orange-ink` that index.css says was made so a
   * warm chip's label clears AA on it — but no tone paired them, so a table
   * wanting "waiting on somebody" had to reach for the SOLID orange and put a
   * block of white-on-orange in a column of soft ones.
   */
  'tint-orange': 'bg-s-orange-tint text-s-orange-ink',
  'tint-green': 'bg-s-green-tint text-s-green',
  'tint-yellow': 'bg-s-yellow-tint text-amber-800',
  'tint-red': 'bg-s-red-tint text-s-red',
  'tint-purple': 'bg-s-purple-tint text-s-purple',
  'tint-gray': 'bg-canvas text-ink-muted',
} as const
export type ChipTone = keyof typeof CHIP_TONES

/** Solid status block/chip (Pay Online, Paid, For Approval, Rejected…). */
export function StatusChip({
  tone,
  children,
  className = '',
}: {
  tone: ChipTone
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-md px-3 py-1 text-center text-xs font-semibold leading-tight ${CHIP_TONES[tone]} ${className}`}
    >
      {children}
    </span>
  )
}

/** Page heading with the thin underline rule (p11/p19/p21). */
export function PageTitle({ children, right, id }: { children: ReactNode; right?: ReactNode; id?: string }) {
  return (
    <div className="mb-6 border-b-2 border-ink/50 pb-2">
      {/*
       * Wraps rather than overflows. The `right` slot carries a search field and
       * the Sort/Filter pair — together ~410px, more than a phone is wide — and
       * a nowrap row of that made the whole page 570–670px on a 390px screen.
       * Every card below then sat left of a rule that ran off the edge, which is
       * the misalignment a reader actually sees. Dropping the controls onto
       * their own line costs nothing at desktop, where the row still fits.
       *
       * The right padding keeps the row clear of the notification bell, which
       * is fixed 20px in from the window's right edge and 40px wide. The rule
       * itself stays full width — only its contents inset. How much the bell
       * reaches into the row depends on the page's own side padding:
       *
       *   below lg  16px of padding, so the bell covers the row's last 44px:
       *             `pr-12` (48px).
       *   lg to xl  40px of padding, so it covers the last 20px — and sat on
       *             Filter, Sort and "Mark all as read" at 1024–1100px. `pr-8`
       *             (32px) clears it by the 12px the row gets below lg too,
       *             rather than holding the phone's 48px, which left a gap
       *             wider than the overlap it answers.
       *   xl up     the column stops short of the bell (it is centred and
       *             capped at 72rem from 1272px), so nothing is reserved and
       *             the desktop row is as it was.
       */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 pr-12 lg:pr-8 xl:pr-0">
        <h1 id={id} className="text-2xl font-bold text-ink">{children}</h1>
        {right}
      </div>
    </div>
  )
}

/**
 * A section of a page that stacks whole screens — the office Home's
 * "Analytics" over its "Permits" (19 October 2026). PageTitle one step down:
 * an h2, a lighter rule, the same wrapping `right` slot for the section's
 * controls, so a phone gets them on their own line rather than a sideways
 * scroll. `id` is the anchor a link can jump to; the heading is `${id}-title`,
 * for the region it names to point at.
 */
export function SectionTitle({
  children,
  right,
  id,
  quiet = false,
}: {
  children: ReactNode
  right?: ReactNode
  id?: string
  /**
   * The heading is for screen readers only and the controls stand alone,
   * right-aligned. For a section under a tab already showing its name, where a
   * visible heading would say the word twice.
   */
  quiet?: boolean
}) {
  return (
    <div id={id} className={`mb-5 scroll-mt-4 ${quiet ? '' : 'border-b border-line pb-2'}`}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <h2 id={id ? `${id}-title` : undefined} className={quiet ? 'sr-only' : 'text-xl font-bold text-ink'}>
          {children}
        </h2>
        {quiet && <span aria-hidden className="flex-1" />}
        {right}
      </div>
    </div>
  )
}

export interface SortFilterOption {
  value: string
  label: string
}

export interface SortFilterMenu {
  value: string
  options: SortFilterOption[]
  onChange: (value: string) => void
}

/**
 * Keep a popover anchored to its button inside the window.
 *
 * The Sort and Filter panels hang from their button's right edge
 * (`right-0`), which is right on a desktop, where the controls sit at the
 * right of a toolbar. On a phone the toolbar wraps and Sort lands at the
 * left margin, and a panel wider than the space to the button's right edge
 * started off the left of the window with its first letters cut away
 * (measured at 360px: 31px off on Manage Applications, 40px on Permits,
 * 59px on Track).
 *
 * Measured after layout and nudged back by whatever spills, with an 8px
 * margin, so the anchoring a desktop sees is untouched; `max-w` keeps a panel
 * from being wider than the window in the first place.
 */
function useKeepInView(ref: RefObject<HTMLElement | null>, open = true) {
  useLayoutEffect(() => {
    if (!open) return
    const panel = ref.current
    if (!panel) return
    function fit() {
      if (!panel) return
      panel.style.translate = ''
      const box = panel.getBoundingClientRect()
      const width = document.documentElement.clientWidth
      const margin = 8
      const shift =
        box.left < margin ? margin - box.left : box.right > width - margin ? width - margin - box.right : 0
      if (shift) panel.style.translate = `${Math.round(shift)}px 0`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [ref, open])
}

/** Optional date-range inputs shown inside the Filter menu. */
export interface SortFilterDateRange {
  from: string
  to: string
  onChange: (from: string, to: string) => void
}

function SortFilterMenuPanel({
  menu,
  fields,
  dateRange,
  onClose,
}: {
  menu: SortFilterMenu
  /**
   * Further narrowing, each its own labelled select.
   *
   * The panel held ONE listbox and an optional date range, which is the whole
   * of what a sort needs and not enough for a filter that narrows on more than
   * one thing at once. The permit register narrows on status, on how soon a
   * certificate lapses, and — for the two readers who see more than one office
   * — on which office issued it; those are separate questions, so they are
   * separate controls rather than one list of combinations.
   *
   * Optional and additive: the five screens already using this pass only
   * `menu`, and render exactly as they did.
   */
  fields?: FilterField[]
  dateRange?: SortFilterDateRange
  onClose: () => void
}) {
  /*
   * Escape closes it.
   *
   * It did not, and the way out was the full-screen `fixed inset-0` button
   * below — a MOUSE affordance. A keyboard reader who opened this menu had no
   * way to dismiss it, and anything they tried to click next had their click
   * swallowed by that overlay instead. A browser test found it by failing to
   * press the Filter button after opening Sort; the overlay was intercepting
   * the pointer, which is the same trap stated in mouse terms.
   *
   * On `document`, not on the panel: focus may legitimately be inside a
   * <select> or a date input in here, and a handler bound to the panel would
   * miss the key once the browser's own picker has it.
   */
  const panelRef = useRef<HTMLDivElement>(null)
  useKeepInView(panelRef)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <>
      <button
        type="button"
        aria-label="Close menu"
        onClick={onClose}
        className="fixed inset-0 z-30 cursor-default"
        tabIndex={-1}
      />
      <div
        ref={panelRef}
        className={`absolute right-0 top-full z-40 mt-2 max-w-[calc(100vw-1rem)] rounded-lg border border-line bg-white p-1.5 text-left shadow-overlay ${
          fields?.length || dateRange ? 'w-64' : 'w-56'
        }`}
      >
        <ul role="listbox">
          {menu.options.map((option) => {
            const active = option.value === menu.value
            return (
              <li key={option.value}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    menu.onChange(option.value)
                    /*
                     * Stay open while the panel holds anything else. Closing
                     * on the first choice is right for a sort — the menu is
                     * the whole decision — and wrong for a filter that
                     * narrows on four things, where it would mean reopening
                     * the panel between every one of them.
                     */
                    if (!dateRange && !fields?.length) onClose()
                  }}
                  /*
                    40px a row on a touch screen. The options touch one
                    another, so a hit box drawn past each would take presses
                    meant for the next; the rows themselves grow instead.
                  */
                  className={`w-full rounded-md px-3 py-1.5 text-left text-sm pointer-coarse:py-2.5 ${
                    active ? 'bg-royal-tint font-semibold text-royal' : 'text-ink hover:bg-canvas'
                  }`}
                >
                  {option.label}
                </button>
              </li>
            )
          })}
        </ul>
        {fields?.map((field) => (
          <label key={field.label} className="mt-1.5 block border-t border-line px-3 py-2.5 text-xs font-semibold text-ink-secondary">
            {field.label}
            <select
              value={field.value}
              onChange={(e) => field.onChange(e.target.value)}
              className="mt-1 w-full rounded-md border border-input-border bg-input px-2 py-1 text-sm font-normal text-ink focus:outline-none focus:ring-2 focus:ring-royal"
            >
              {field.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        {dateRange && (
          <div className="mt-1.5 space-y-2 border-t border-line px-3 py-2.5">
            <label className="block text-xs font-semibold text-ink-secondary">
              From
              <input
                type="date"
                value={dateRange.from}
                onChange={(e) => dateRange.onChange(e.target.value, dateRange.to)}
                className="mt-1 w-full rounded-md border border-input-border bg-input px-2 py-1 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-royal"
              />
            </label>
            <label className="block text-xs font-semibold text-ink-secondary">
              To
              <input
                type="date"
                value={dateRange.to}
                onChange={(e) => dateRange.onChange(dateRange.from, e.target.value)}
                className="mt-1 w-full rounded-md border border-input-border bg-input px-2 py-1 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-royal"
              />
            </label>
          </div>
        )}
      </div>
    </>
  )
}

/**
 * `Sort ⇅  Filter ▽` (p14). A half with no menu is not drawn.
 *
 * It used to fall back to a static `<span>` carrying the same words and glyph
 * as the real control — the prototype's ornament, kept so a screen could look
 * finished before its sorting existed. Three screens then shipped with it:
 * Messages offered a "Filter" that was not a button, and Other Requirements and
 * Drafts offered both. A reader cannot tell a control that does nothing from
 * one that is broken, so every one of them reads as a fault in the app.
 *
 * Both halves are now real or absent. If a screen looks bare without them, the
 * answer is to give it a menu, not to draw one.
 */
export function SortFilter({
  sort,
  filter,
  filterFields,
  dateRange,
}: {
  sort?: SortFilterMenu
  filter?: SortFilterMenu
  /** Extra narrowing controls inside the Filter panel. See the panel's note. */
  filterFields?: FilterField[]
  dateRange?: SortFilterDateRange
} = {}) {
  const [openMenu, setOpenMenu] = useState<'sort' | 'filter' | null>(null)
  /*
   * "Something is narrowing this" — what colours the Filter button. Each
   * control is compared against its OWN first option, which is the convention
   * every caller follows for "no narrowing" ("All", "Any"), rather than
   * against an empty string: a filter whose neutral value is a word would
   * otherwise read as permanently active.
   */
  const filterActive =
    (filter && filter.value !== filter.options[0]?.value) ||
    Boolean(filterFields?.some((f) => f.value !== f.options[0]?.value)) ||
    Boolean(dateRange && (dateRange.from || dateRange.to))

  /*
   * ── The button says what it is set to ──────────────────────────────────
   *
   * Both read a bare "Sort" and "Filter" until 24 September 2026, so the
   * order a list was in could only be discovered by opening the menu and
   * finding the tick. On a page of twenty drafts that is a click to answer
   * a question the heading should have answered.
   *
   * The chosen option's own label, looked up rather than stored: the menus
   * already hold {value, label} pairs and the caller has named each one for
   * the panel, so there is nothing new to keep in step — a label edited
   * there changes here for free.
   *
   * FILTER falls back to the word alone when nothing is narrowed. Its first
   * option is the "All" entry by convention (`filterActive` above relies on
   * exactly that), and a button reading "Filter: All statuses" spends width
   * to say that no filter is on — which the plain word already says.
   *
   * SORT always shows its value, because a list is always in SOME order and
   * there is no neutral state to fall back to.
   */
  const sortLabel = sort?.options.find((o) => o.value === sort.value)?.label

  /*
   * ── It names whichever control is actually narrowing ───────────────────
   *
   * This read the PRIMARY filter's label and nothing else, so a panel whose
   * only active control was one of `filterFields` printed "Filter: Any owner"
   * — the neutral label, on a button coloured to say a filter was on, while
   * the list was narrowed by something the button did not mention. It said
   * the opposite of what was true.
   *
   * So the narrowed controls are collected and the button names them: one by
   * its own label, several by their count, because "Filter: Has unbilled
   * fees, Never filed, Owner is blacklisted" is wider than the button and
   * stops being readable at two.
   */
  const narrowedLabels = [
    filter && filter.value !== filter.options[0]?.value
      ? filter.options.find((o) => o.value === filter.value)?.label
      : undefined,
    ...(filterFields ?? []).map((f) =>
      f.value !== f.options[0]?.value
        ? f.options.find((o) => o.value === f.value)?.label
        : undefined,
    ),
    dateRange && (dateRange.from || dateRange.to) ? 'Dated' : undefined,
  ].filter(Boolean) as string[]

  const filterLabel = !filterActive
    ? undefined
    : narrowedLabels.length === 1
      ? narrowedLabels[0]
      : `${narrowedLabels.length} filters`

  const sortInner = (
    <>
      {/*
        "Sort: Newest first". The colon carries the relationship for a screen
        reader too, which reads the button's whole text as its name — no
        `aria-label` to write, and none to let drift.
      */}
      Sort{sortLabel ? `: ${sortLabel}` : ''}{' '}
      <ChevronDownIcon size={14} className="rotate-180" />
      <ChevronDownIcon size={14} className="-ml-2.5" />
    </>
  )
  const filterInner = (
    <>
      Filter{filterLabel ? `: ${filterLabel}` : ''}
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4 5h16l-6.5 8v5L10 20v-7L4 5Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      </svg>
    </>
  )

  /*
   * ── On a narrow screen ──────────────────────────────────────────────────
   *
   * Each button keeps its label on one line, and Filter drops under Sort when
   * the two do not fit side by side. On a 360px phone "Sort: Business name
   * (A–Z)" broke after "(A–" with its chevrons stranded beside the break. My
   * Permits fixed that for itself with selectors reaching into this
   * component; it belongs here, where every list gets it.
   *
   * On a touch screen each button answers a press across 44px of height, not
   * the 20px of its text (`tap-44`, index.css), and the two sit 24px apart
   * once Filter has wrapped, so neither box reaches over the other button.
   */
  const trigger =
    'tap-44 inline-flex items-center gap-1 whitespace-nowrap rounded px-1 hover:text-ink'

  return (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-secondary pointer-coarse:gap-y-6">
      {sort && (
        <span className="relative">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={openMenu === 'sort'}
            onClick={() => setOpenMenu(openMenu === 'sort' ? null : 'sort')}
            className={`${trigger} ${openMenu === 'sort' ? 'text-ink' : ''}`}
          >
            {sortInner}
          </button>
          {openMenu === 'sort' && (
            <SortFilterMenuPanel menu={sort} onClose={() => setOpenMenu(null)} />
          )}
        </span>
      )}
      {filter && (
        <span className="relative">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={openMenu === 'filter'}
            onClick={() => setOpenMenu(openMenu === 'filter' ? null : 'filter')}
            className={`${trigger} ${openMenu === 'filter' || filterActive ? 'font-semibold text-royal' : ''}`}
          >
            {filterInner}
          </button>
          {openMenu === 'filter' && (
            <SortFilterMenuPanel
              menu={filter}
              fields={filterFields}
              dateRange={dateRange}
              onClose={() => setOpenMenu(null)}
            />
          )}
        </span>
      )}
    </span>
  )
}

export interface FilterField {
  label: string
  value: string
  options: SortFilterOption[]
  onChange: (value: string) => void
}

/**
 * The slider-glyph filter control the analytics screens carry in their header
 * (p105/p106). The glyph is the prototype's affordance; the panel behind it
 * holds real labelled selects, because a control you cannot name is a control
 * you cannot use with a screen reader.
 */
export function FilterMenu({ fields, label = 'Filter' }: { fields: FilterField[]; label?: string }) {
  const [open, setOpen] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  useKeepInView(panelRef, open)

  return (
    <span className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen(!open)}
        className={`flex h-10 w-10 items-center justify-center rounded-lg border transition-colors ${
          open ? 'border-royal bg-royal-tint text-royal' : 'border-transparent text-royal hover:bg-royal-tint'
        }`}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle cx="15" cy="7" r="2.2" fill="#d1dbeb" stroke="currentColor" strokeWidth="2" />
          <circle cx="9" cy="12" r="2.2" fill="#d1dbeb" stroke="currentColor" strokeWidth="2" />
          <circle cx="13" cy="17" r="2.2" fill="#d1dbeb" stroke="currentColor" strokeWidth="2" />
        </svg>
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Close filter"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-30 cursor-default"
            tabIndex={-1}
          />
          <div
            ref={panelRef}
            role="dialog"
            aria-label={label}
            className="absolute right-0 top-full z-40 mt-2 w-64 max-w-[calc(100vw-1rem)] space-y-3 rounded-lg border border-line bg-white p-4 text-left shadow-overlay"
          >
            {fields.map((field) => (
              <label key={field.label} className="block">
                <FieldLabel>{field.label}</FieldLabel>
                <select
                  value={field.value}
                  onChange={(e) => field.onChange(e.target.value)}
                  className={inputCls}
                >
                  {field.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </>
      )}
    </span>
  )
}

/** White shadow card — the prototype's base surface. */
export function ProtoCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl bg-white shadow-card ${className}`}>{children}</div>
}

/** Status card with the colored top bar (p50/p52/p54/p57/p58). */
export function StatusCard({
  tone,
  children,
}: {
  tone: 'orange' | 'green' | 'yellow' | 'red'
  children: ReactNode
}) {
  const bar =
    tone === 'green' ? 'bg-s-green' : tone === 'yellow' ? 'bg-s-yellow' : tone === 'red' ? 'bg-s-red' : 'bg-s-orange'
  return (
    /* Same corner as ProtoCard. This is the base surface with a bar on top, and
       at rounded-md it sat directly above 2xl cards of the identical width on
       the application-status screen, reading as two different card families. */
    <div className="overflow-hidden rounded-2xl bg-white shadow-card">
      <div className={`h-2.5 ${bar}`} />
      <div className="flex flex-col items-center gap-3 px-8 py-10">{children}</div>
    </div>
  )
}

/** Filled light-blue input classes — apply to input/select/textarea. */
/*
 * ── One step tighter, 24 September 2026 ──────────────────────────────────
 *
 * `py-2.5 px-3.5` became `py-2 px-3` on the client's instruction to take the
 * forms in: *"they took so much space... MAXIMIZE THE SPACING."* Four pixels
 * a box does not sound like much and there are sixty boxes across the
 * application.
 *
 * It stops there rather than going smaller. At `text-sm` this leaves the
 * control about 38px tall, which is still a comfortable pointer and touch
 * target; another step would buy a few more pixels and start costing people
 * on phones, and WCAG 2.1 AA operability is not negotiable against density.
 */
/*
 * On a touch screen the box is 40px, not 38: index.css gives every text box
 * and select a 40px minimum under `pointer: coarse`, two pixels a mouse never
 * sees. See the note there.
 */
export const inputCls =
  'w-full rounded-lg border border-input-border bg-input px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-royal'

/**
 * The same box, capped for answers that are short by nature.
 *
 * ── Why a cap and not a width ────────────────────────────────────────────
 *
 * `inputCls` is `w-full`, so a box holding "Jr." is as wide as one holding a
 * business name — which is the other half of what the client called *"field
 * boxes being too long or big"*. A long box also lies about the answer: it
 * invites a sentence where the form wants three characters.
 *
 * `w-full max-w-*` keeps the shrink. A fixed `w-40` would overflow its
 * column on a narrow phone, and the grid this sits in is one column there.
 *
 * For suffixes, extensions, percentages and counts — never for a name, an
 * address or anything an applicant might reasonably write a lot into.
 */
export const inputClsShort = `${inputCls} max-w-[10rem]`

/**
 * The application forms' field grid — Business Information's section A,
 * shared so every section and every office sheet is laid out the same way.
 *
 * Client, 19 October 2026, of section A: *"I also already like the
 * compactness of this. Can this layout be applied too on the other sections or
 * EVEN OTHER FORMS?"* This is that layout, lifted out of the wizard so the
 * other forms reuse it instead of copying its classes.
 *
 * Twelve columns, sized by the width of the SHEET, not the window
 * (`@container`), because the same JSX is drawn narrower on the review step:
 * quarters from 56rem, halves from 36rem, one column below that. A cell takes
 * one of the `formCell` spans so it starts and ends on a column line.
 *
 * `field-grid` is what lines a row up — labels from one top edge, boxes on
 * one line, however many lines a label wraps to. See the rule in index.css.
 */
export const formGridCls = '@container field-grid grid grid-cols-12 gap-x-5 gap-y-4'

/**
 * How much of a `formGridCls` row a field takes.
 *
 *   short   — a few digits: a count, an area, a ZIP code, a lot or block
 *             number. A sixth of a wide sheet, two to a row on a phone.
 *             Client, 20 October 2026: *"No. of Employees Residing within
 *             Malabon's answer surely isn't that long, so why that big of a
 *             text box?"*
 *   quarter — a short answer: a date, a phone number, a name part
 *   half    — a medium one: a name, an e-mail, a short select
 *   wide    — three quarters: a long name or a group of pills
 *   full    — an address, a description, a checklist, a map
 *   third   — a card holding two lines, not one box: the amendment step's
 *             Current/New pairs, which a quarter squeezed to a box narrower
 *             than its own placeholder (20 October 2026)
 *
 * Each is one column on a phone and half the sheet from 36rem.
 */
export const formCell = {
  short: 'col-span-6 @xl:col-span-4 @4xl:col-span-2',
  quarter: 'col-span-12 @xl:col-span-6 @4xl:col-span-3',
  third: 'col-span-12 @xl:col-span-6 @4xl:col-span-4',
  half: 'col-span-12 @xl:col-span-6',
  wide: 'col-span-12 @4xl:col-span-9',
  full: 'col-span-12',
} as const

/**
 * The message a field makes about itself, floated over its label.
 *
 * Client, 24 September 2026: *"Can you make the warning messages like pop-ups
 * near the title instead of text appearing below the field."*
 *
 * ── Why the paragraph had to go ──────────────────────────────────────────────
 *
 * It was `<p className="mt-1 text-xs ...">` in the flow, directly under the
 * box, and on a form packed into one wrapping row that is expensive twice
 * over. It ADDS HEIGHT to its own cell, so the whole row grows and every other
 * field on it gains a band of empty space beside its box — the exact white
 * space this form has spent the week having squeezed out of it. And on a
 * narrow cell a sentence like "Enter your SEC Registration Number as it is
 * printed on your certificate — letters, numbers, spaces and dashes, and at
 * least one digit" wraps to four lines, so a single mistyped field could push
 * the three beside it down by fifty pixels.
 *
 * Absolute positioning costs nothing: the bubble is out of flow, the row keeps
 * its height, and the fields around it do not move when a message appears or
 * goes. That last part matters more than the space — a layout that reflows
 * while somebody is tabbing through it moves the box they were aiming at.
 *
 * ── It is not a tooltip ──────────────────────────────────────────────────────
 *
 * There is no hover or focus trigger and nothing to dismiss. It is shown for
 * exactly as long as the field is wrong, which is what separates this from the
 * pattern it resembles: an error somebody has to go looking for is an error
 * they will submit the form without reading, and hover does not exist on the
 * phones a good share of these filings come from.
 *
 * ── What it keeps from the paragraph ─────────────────────────────────────────
 *
 * `id`, so `aria-describedby` on the input still reaches it and the message is
 * read out as part of the field rather than found later by hunting.
 * `role="alert"`, so it is announced when it appears. A screen reader is
 * unaffected by any of the positioning above — this is a visual change, and
 * the accessible behaviour is the thing that must NOT change with it.
 *
 * Anchored bottom-right of the cell's top edge, with a tail pointing down at
 * the label. It needs `relative` on that cell; without it the bubble escapes to
 * the nearest positioned ancestor and lands somewhere unrelated, which is the
 * one way to get this wrong.
 */
export function FieldError({
  id,
  children,
  /**
   * Which edge of the cell the bubble and its tail line up with.
   *
   * `left` by default, and for the reason the client asked for the bubble at
   * all: the tail then sits four pixels in from the cell's left edge, which
   * is directly over the start of the label — *"near the title"*. Aligned
   * right, the tail points down at the far end of the field instead, and on
   * a wide cell that is a long way from the question it is about.
   *
   * A bubble wider than its cell overhangs, which is the point of floating
   * it; `right` is there for a cell far enough right that the overhang would
   * leave the card.
   */
  align = 'left',
  tone = 'error',
}: {
  id?: string
  children: ReactNode
  align?: 'left' | 'right'
  /**
   * `note` for a message that is not a complaint.
   *
   * The TIN's "leave it blank and an officer will ask for it" is the case
   * this exists for: it has the same layout problem as an error — text under
   * a box, growing the row — and none of its meaning. Red would tell an
   * applicant they had done something wrong by exercising a choice the form
   * offers them.
   *
   * It also drops `role="alert"`. An alert interrupts whatever a screen
   * reader is saying; a note about an optional field has not earned that.
   */
  tone?: 'error' | 'note'
}) {
  return (
    <span
      id={id}
      role={tone === 'error' ? 'alert' : undefined}
      className={`pointer-events-none absolute bottom-full z-30 mb-1 w-max max-w-[17rem] rounded-lg px-2.5 py-1.5 text-left text-xs font-medium leading-snug text-white shadow-lg ${
        tone === 'error' ? 'bg-s-red' : 'bg-ink'
      } ${align === 'left' ? 'left-0' : 'right-0'}`}
    >
      {children}
      {/*
        The tail. A rotated square rather than a border triangle, because the
        bubble has a shadow and a CSS triangle cannot carry one — the join
        would show as a hard edge under the corner. Half of it sits inside the
        bubble, so the rotation seam is hidden behind the fill.
      */}
      <span
        aria-hidden="true"
        className={`absolute top-full -mt-1 h-2 w-2 rotate-45 ${
          tone === 'error' ? 'bg-s-red' : 'bg-ink'
        } ${align === 'left' ? 'left-4' : 'right-4'}`}
      />
    </span>
  )
}

/**
 * Field label above an input.
 *
 * The asterisk is drawn red and hidden from assistive tech, with the word
 * "required" carried beside it in a visually-hidden span. Colour and a glyph
 * are the whole of the signal on screen (DESIGN.md, "Never Color Alone"), and
 * a bare `*` is read by screen readers as "star", "asterisk" or nothing at all
 * depending on the reader and its punctuation setting — so the one group who
 * cannot see the red is also the group most likely to hear nothing. The
 * sentence at the foot of each wizard step explains the convention for sighted
 * readers; this is the same sentence for everyone else.
 */
/**
 * "(optional)", after a question that may be left blank.
 *
 * Client, 17 October 2026: *"For all optional/non-required fields in ALL
 * APPLICATION forms, put an '(optional)' (some already have this so just make
 * sure they are of the same font/style)."* Some did — four hand-written spans
 * in three slightly different spellings of the same classes, and one with a
 * margin and a space both, so it sat further from its label than the rest.
 * This is the one rendering, for FieldLabel's `optional`, for FieldShell's,
 * and for every label that is not a FieldLabel (an upload tile's title, a
 * fieldset legend, a group heading).
 *
 * Inherits its label's SIZE and sets only weight and colour, so it is the
 * same relative to whatever it follows: regular weight in muted ink beside a
 * semibold label, readable as a note about the question rather than part of
 * its name.
 *
 * A real space inside the span, not `ml-1` on it. Two reasons: the space is
 * where a long label in a narrow column may wrap — "Address(optional)" with
 * no space between is one unbreakable word, which overflows its cell — and a
 * screen reader joins inline text without inventing spaces, so the margin
 * version was announced as "Website Address(optional)".
 *
 * Optional and required are opposites; a label carries one or the other or,
 * for a read-only answer the system fills in, neither.
 */
export function OptionalTag() {
  return <span className="font-normal text-ink-muted">{' (optional)'}</span>
}

export function FieldLabel({
  children,
  required,
  optional,
  number,
}: {
  children: ReactNode
  required?: boolean
  /**
   * The question may be left blank — no gate on its step ever asks for it.
   * Renders `<OptionalTag />`; see there for why it looks the way it does.
   * Never set together with `required`.
   */
  optional?: boolean
  /**
   * The field's position on its step, printed before the label.
   *
   * The "still needed" list at the foot of each wizard step names the fields
   * the applicant has not answered, and naming was all it did: on a step with
   * seventeen questions, "Form of Organization, Your registration number, Tax
   * Identification Number (TIN)" sent them hunting. Numbering both ends of that
   * sentence is the client's ask, and the numbers come from one ordered list
   * per step so the two cannot disagree.
   */
  number?: number
}) {
  /*
   * `leading-snug`: the label set no line height of its own and inherited the
   * body's 24px, which is a paragraph's spacing on a 13px label. Nobody saw it
   * while labels sat on one line; a label that wraps in a narrow column read
   * as two loose lines with a gap between them. TinInput's legend and
   * ContactNumberInput's `legendCls` carry the same classes, so a fieldset
   * question beside a labelled box still starts on the same line.
   */
  return (
    <span className="field-label mb-1.5 block text-[13px] font-semibold leading-snug text-ink">
      {number !== undefined && <span className="tnum text-ink-muted">{number}. </span>}
      {children}
      {/*
        A no-break space before the asterisk, not a plain one. A plain space
        is a place to wrap, so a label one character too long for its column
        left the asterisk alone on a second line — Section A's item 15 did
        exactly that — and an orphaned red star reads as a stray mark, not as
        "this field is required".
      */}
      {required && (
        <>
          <span className="text-s-red" aria-hidden="true">{'\u00a0*'}</span>
          <span className="sr-only"> (required)</span>
        </>
      )}
      {optional && !required && <OptionalTag />}
    </span>
  )
}

/** Royal pill button (primary). */
/**
 * ── The two aria props are declared, because TypeScript will not miss them ──
 *
 * They were being passed and silently thrown away. A JSX attribute whose name
 * contains a hyphen is not checked against a component's prop type — it is not
 * a valid identifier, so `tsc` says nothing — and the props this function
 * destructures were the only ones that reached the DOM. So
 * `<PillButton aria-disabled={…} aria-describedby="…">` compiled, read
 * correctly, reviewed correctly, and rendered a button with neither attribute.
 *
 * What that cost, on the clearance sheet's Submit: the guard is in `onClick`,
 * so the press really was refused, but nothing said so to anyone not looking at
 * the opacity. A screen reader announced an ordinary, available button, and the
 * sentence naming what was still missing — `aria-describedby` pointing at
 * `office-form-state` — was never associated with it. The comment above that
 * call site explains at length why `aria-disabled` was chosen over `disabled`
 * (a control removed from the tab order takes its explanation with it), and the
 * attribute it argues for was not being rendered at all.
 *
 * Declared by their real, hyphenated names rather than smuggled in as
 * `ariaDisabled`: the call sites are already written the accessible way, they
 * are how every other button in this file spells it, and a second spelling is
 * one more thing to get wrong. Found by an end-to-end test asserting the
 * attribute, which is the only kind of test that could have found it.
 */
export function PillButton({
  children,
  onClick,
  type = 'button',
  disabled,
  className = '',
  'aria-disabled': ariaDisabled,
  'aria-describedby': ariaDescribedBy,
}: {
  children: ReactNode
  onClick?: () => void
  type?: 'button' | 'submit'
  disabled?: boolean
  className?: string
  'aria-disabled'?: boolean
  'aria-describedby'?: string
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-disabled={ariaDisabled}
      aria-describedby={ariaDescribedBy}
      className={`inline-flex items-center justify-center rounded-full bg-royal px-7 py-2.5 text-sm font-semibold text-white shadow-card transition-colors hover:bg-royal-hover disabled:opacity-60 ${className}`}
    >
      {children}
    </button>
  )
}
