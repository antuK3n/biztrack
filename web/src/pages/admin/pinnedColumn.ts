/*
 * ── A register's naming column, pinned while the table scrolls sideways ────
 *
 * The office and admin registers keep their columns at every width: the staff
 * read them at desks, and a table folded into cards stops being something you
 * run an eye down. Below 1280px most of them are wider than their card (a 360px
 * phone leaves 328px of card), so they scroll sideways inside it, and the
 * column that names the row — the OR No., the business, the tracking ID — is
 * pinned at the left edge while the rest passes underneath. Without it a reader
 * scrolled across to an amount or a status is looking at a row with no name.
 *
 * Its right edge is ruled with an inset shadow rather than a border. A table's
 * borders are collapsed (Tailwind's preflight), so a `border-r` belongs to the
 * grid, not to the pinned cell: it scrolls away with the columns the moment the
 * table moves, which is exactly when the edge needs marking.
 *
 * Nothing is pinned from 1280px, where every one of these tables fits its card,
 * so the desktop is drawn exactly as it was — including a row's hover tint,
 * which a pinned cell's solid fill would otherwise cover.
 *
 * The Permits register is not drawn from this: it pins at every width, Actions
 * as well, at the client's request (see PermitsPage).
 */

/** Pinned below 1280px, ruled on its right. Add a fill: the columns pass under it. */
export const PIN_EDGE = 'max-xl:sticky max-xl:left-0 max-xl:z-[1] max-xl:shadow-[inset_-1px_0_0_var(--color-line)]'

/** A heading on the usual header row: canvas at 50% on white, made solid. */
export const PIN_HEAD = `${PIN_EDGE} max-xl:bg-[#e8edf5]`

/** A cell on a white row. */
export const PIN_CELL = `${PIN_EDGE} max-xl:bg-white`

/**
 * The box the table scrolls in. Give it `tabIndex={0}`, `role="region"` and an
 * `aria-label` ending "scrolls sideways": a box that scrolls but cannot be
 * focused hides every column past its edge from a reader without a mouse.
 */
export const SCROLL_REGION =
  'overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-royal'
