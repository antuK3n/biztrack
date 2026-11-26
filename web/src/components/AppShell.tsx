import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { createPortal } from 'react-dom'
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
/*
 * `api` and `toApiError` used to be imported here too. Their only consumer was
 * the email-verification banner (checklist item 99), which resent the
 * verification mail; the banner is gone, so the client goes with it.
 */
import { loginPathFor, portalPath } from '../lib/api'
import { navItemsFor, restrictionDestination } from '../lib/nav'
import { unread as unreadApi } from '../lib/resources'
import type { User } from '../lib/types'
import { useAuth } from '../stores/auth'
import { useNotifications } from '../stores/notifications'
import { ChatBubble } from './ChatBubble'
import { MESSAGES_READ_EVENT } from './MessagesPanel'
import { AccountRestrictedModal } from './ui/Proto'
import { BellIcon, MenuIcon } from './icons'
import { OfficeHoursNotice } from './OfficeHoursNotice'
import { PermitRevokedModal } from './PermitRevokedModal'
import { PretendDateBanner } from './PretendDateBanner'

const ROLE_LABELS: Record<string, string> = {
  business_owner: 'Business owner',
  bplo_staff: 'BPLO staff',
  sanitary_officer: 'Sanitary officer',
  fire_inspector: 'Fire inspector',
  zoning_officer: 'Zoning officer',
  obo_staff: 'Building official staff',
  cenro_officer: 'Environment officer',
  market_admin: 'Market administrator',
  admin: 'Super Administrator',
}

export function roleLabel(user: User): string {
  return user.roles.map((r) => ROLE_LABELS[r] ?? r).join(', ')
}

/* Prototype rail (PDF p5/p61): royal column, icon + tiny label, active = white tile. */
/*
 * `unreadMessages` is passed down rather than polled here: the bell needs the
 * same request, and two components each polling would double the traffic for
 * one answer.
 *
 * ── One rail, pinned or drawn out ──────────────────────────────────────────
 *
 * At lg and up the rail is pinned to the left edge, as in the prototype. Below
 * lg it used to be `hidden`, and the tab bar was the whole of navigation —
 * which carries only the entries nav.ts marks `mobile`. Everything else had no
 * door at all under 1024px: Inspectors, Analytics, Other Requirements, the
 * administrator's eleven screens, and for every role the account menu with
 * Profile, Settings and Log Out. Zooming a desktop browser crosses the same
 * line (1440px at 150% is 960 CSS px), which is how it surfaced: "when zooming
 * in, the navbar gets completely broken" [Ken, November 2026]. The
 * administrator at 960px was left a tab bar holding Home and nothing else.
 *
 * Below lg the same element now slides in from the left as a drawer, opened
 * by the tab bar's menu button. One element rather than a second copy, so the
 * phone and the desktop can never offer different doors. `open` only matters
 * below lg; at lg the `lg:` classes pin it whatever the state says.
 */
function Rail({
  user,
  unreadMessages,
  open,
  onNavigate,
  railRef,
}: {
  user: User
  unreadMessages: number
  open: boolean
  onNavigate: () => void
  railRef: RefObject<HTMLElement>
}) {
  const navigate = useNavigate()
  const logout = useAuth((s) => s.logout)
  /*
   * Every destination in this shell stays inside the portal the tab is on.
   * The rail is shared by both sites, so a bare '/settings' would walk a
   * signed-in officer out of /staff and onto the citizen site — where their
   * token does not apply and they would look signed out.
   */
  const portal = useAuth((s) => s.portal)
  const [flyout, setFlyout] = useState(false)
  const [confirmOut, setConfirmOut] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!flyout) return
    function onPointerDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setFlyout(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [flyout])

  async function signOut() {
    await logout()
    navigate(loginPathFor(portal))
  }

  const initials = `${user.first_name[0] ?? ''}${user.last_name[0] ?? ''}`.toUpperCase()

  return (
    /*
      Closed, the drawer is `invisible` as well as off-canvas, so its links
      leave the tab order and the accessibility tree rather than being
      reachable by Tab while out of sight. `visibility` is in the transition
      list so it flips after the slide out, not before it.

      `min-h-0` on the nav: it is the part that scrolls when the screen is
      short (a zoomed laptop, a phone on its side), so the account button
      below it always stays on screen.
    */
    <aside
      id="app-rail"
      ref={railRef}
      className={`fixed inset-y-0 left-0 z-50 flex w-20 flex-col items-center bg-royal py-4 transition-[translate,visibility] duration-200 ease-out lg:visible lg:z-30 lg:translate-none lg:shadow-none print:!hidden ${
        open ? 'visible translate-x-0 shadow-overlay' : 'invisible -translate-x-full'
      }`}
    >
      <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto">
        {navItemsFor(user, portal).map((item) =>
          item.to ? (
            <NavLink
              key={item.label}
              to={item.to}
              // A drawer closes on navigating; pressing the page you are
              // already on changes no route, so close it here as well.
              onClick={onNavigate}
              /*
                ── The count, said out loud ──────────────────────────────────

                The badge is `aria-hidden`, and the link carried no name of its
                own, so a screen reader heard "Messages" and nothing else: the
                one reader who cannot see the red disc was the one reader not
                told about it. UnreadBadge's own note claimed this was already
                handled — "it is also spelled out for a screen reader on the
                link itself" — which was true of the intention and not of the
                code.

                Only when there IS something unread, so the name stays exactly
                "Messages" the rest of the time. That keeps the rail's quiet
                state matching its visible label, and it is what the e2e suite
                asserts when it checks which doors a restricted account keeps.
              */
              aria-label={
                item.to?.endsWith('/messages') && unreadMessages > 0
                  ? `${item.label}, ${unreadMessages} unread`
                  : undefined
              }
              className="group flex w-20 flex-col items-center gap-1 py-1.5"
            >
              {({ isActive }) => (
                <>
                  <span
                    className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                      isActive ? 'bg-white shadow-card' : 'group-hover:bg-white/15'
                    }`}
                    // relative: UnreadBadge pins itself to this box's corner.
                    style={{ position: 'relative' }}
                  >
                    <item.icon size={22} className={isActive ? 'text-royal' : 'text-white'} />
                    {item.to?.endsWith('/messages') && <UnreadBadge count={unreadMessages} />}
                  </span>
                  {/* Two lines' worth of box on every item, wrapped or not, so
                      the icons above them stay on one pitch down the rail.
                      "Other Requirements" wrapping used to push everything
                      below it 12px out of step. A one-line label is centred
                      in that box rather than hung from its top (20 October
                      2026, "some have unequal spacing and are not really
                      centered"): hung, it sat 2px under its icon and 14px
                      over the next. */}
                  <span className="flex h-6 w-[72px] items-center justify-center text-center text-[10px] leading-3 text-white underline-offset-2 group-hover:underline">
                    {item.label}
                  </span>
                </>
              )}
            </NavLink>
          ) : (
            <span
              key={item.label}
              aria-disabled="true"
              title="Coming soon"
              className="flex w-20 flex-col items-center gap-1 py-1.5 opacity-55"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-xl">
                <item.icon size={22} className="text-white" />
              </span>
              <span className="flex h-6 w-[72px] items-center justify-center text-center text-[10px] leading-3 text-white">
                {item.label}
              </span>
            </span>
          ),
        )}
      </nav>

      {/*
       * Bottom: the account flyout (p10). Staff used to get a bare logout icon,
       * which left them no route to Settings and so no way to change their own
       * password (tester item 74). Everyone gets the same menu now.
       */}
      <div ref={rootRef} className="relative mt-2">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={flyout}
          aria-label="Account menu"
          onClick={() => setFlyout((v) => !v)}
          className="flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-sm font-semibold text-royal shadow-card"
        >
          {initials}
        </button>
        {flyout && (
          <div
            role="menu"
            aria-label="Account"
            className="absolute bottom-0 left-16 z-40 w-44 rounded-r-xl bg-royal-deep py-3 shadow-overlay"
          >
            {[
              /*
                -- Settings is not an office account's to open ---------------

                An officer's name, mobile number, office and role are the
                super admin's to set [client, 28 September 2026]. The officer
                directory is the register's record of who staffs which office,
                and a record people can quietly edit about themselves is not
                one - a reviewer could change the office their filings are
                routed to without anybody being told.

                `department_id` is the test, and it is the honest one: an
                office account has one, a business owner has none and neither
                does the super admin. Owners keep Settings, because their
                details are theirs.

                What they get instead is the pinned conversation at the top of
                Messages. See ProfilePage for the sentence that points at it.
              */
              ...(user.department === null
                ? [{ label: 'Settings', to: portalPath(portal, '/settings') }]
                : []),
              // Profile reads the account record; Settings edits it.
              { label: 'Profile', to: portalPath(portal, '/profile') },
            ].map((l) => (
              <button
                key={l.label}
                type="button"
                role="menuitem"
                onClick={() => {
                  setFlyout(false)
                  navigate(l.to)
                }}
                className="block w-full px-5 py-2.5 text-left text-sm font-medium text-white underline underline-offset-2 hover:bg-white/10"
              >
                {l.label}
              </button>
            ))}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setFlyout(false)
                setConfirmOut(true)
              }}
              className="block w-full px-5 py-2.5 text-left text-sm font-medium text-white underline underline-offset-2 hover:bg-white/10"
            >
              Log Out
            </button>
          </div>
        )}
      </div>

      {/*
        Portalled out of the rail. Rendered inside it, the dialog shared the
        rail's fate: `display: none` under lg took it away with the rail, and
        the drawer's `translate` makes the rail the containing block for
        anything `fixed` inside it, which would pin the "full-screen" overlay
        to an 80px column.
      */}
      {confirmOut &&
        createPortal(
          <LogoutModal
            onCancel={() => setConfirmOut(false)}
            onConfirm={() => {
              setConfirmOut(false)
              void signOut()
            }}
          />,
          document.body,
        )}
    </aside>
  )
}

/* Prototype WARNING modal (p18): blue header, centered text, split footer. */
function LogoutModal({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
      {/* Capped at the window like ProtoModal, so Cancel and Yes stay on a short screen. */}
      <div className="flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-md bg-white shadow-overlay">
        <div className="shrink-0 bg-royal px-5 py-3 text-base font-bold tracking-wide text-white">WARNING</div>
        <p className="min-h-0 overflow-y-auto px-8 py-10 text-center text-base text-ink">
          Are you sure you want to log out of this account?
        </p>
        <div className="grid shrink-0 grid-cols-2">
          <button
            type="button"
            onClick={onCancel}
            className="bg-modal-cancel py-3.5 text-sm font-semibold text-ink underline underline-offset-2 hover:brightness-95"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="bg-modal-confirm py-3.5 text-sm font-semibold text-ink underline underline-offset-2 hover:brightness-95"
          >
            Yes
          </button>
        </div>
      </div>
    </div>
  )
}

const UNREAD_POLL_MS = 30_000

/**
 * How much is waiting, refreshed while the shell is mounted.
 *
 * Polled rather than pushed because the whole app is: there are no websockets
 * here and the message transcript already refreshes on a timer. 30s matches it,
 * so the badge and the conversation never disagree by more than one tick.
 *
 * A failed poll keeps the last known counts rather than resetting to zero. The
 * badge is an invitation to look, and flicking it off because one request lost
 * the network would hide mail that is still sitting there.
 *
 * ── Why the notification count goes into the store rather than staying here ──
 *
 * Two branches grew a bell badge independently, and both were right about
 * something. This poll knows about BOTH counters — messages and notifications —
 * from one request. The notifications store knows when the count has just
 * changed for a reason: the notifications page reads a row and calls
 * `setUnread` with a number fresher than any poll can be.
 *
 * Keeping both would have meant two sources of truth for one number, with the
 * bell contradicting the page for up to thirty seconds after a read. So the
 * poll WRITES the notification count into the store and the bell READS it from
 * there: the timer keeps it current, the page corrects it instantly, and there
 * is one number. Messages have no such store, so they stay local.
 */
function useUnread() {
  const [counts, setCounts] = useState({ messages: 0, notifications: 0 })
  const setUnread = useNotifications((s) => s.setUnread)

  useEffect(() => {
    let cancelled = false

    const poll = () => {
      unreadApi
        .summary()
        .then((next) => {
          if (cancelled) return
          setCounts(next)
          setUnread(next.notifications)
        })
        .catch(() => {
          /* keep the last known counts */
        })
    }

    poll()
    const timer = setInterval(poll, UNREAD_POLL_MS)
    // Opening a conversation reads it; ask again now rather than show a count
    // for mail the reader is looking at until the next tick.
    window.addEventListener(MESSAGES_READ_EVENT, poll)
    return () => {
      cancelled = true
      clearInterval(timer)
      window.removeEventListener(MESSAGES_READ_EVENT, poll)
    }
  }, [setUnread])

  return counts
}

/**
 * The count on an icon.
 *
 * Never colour alone: the number IS the information, and it is also spelled out
 * for a screen reader on the link itself — a bare "3" read after a link called
 * "Messages" sounds like a position in a list.
 *
 * Capped at 99+ so a long-neglected inbox cannot widen the rail.
 */
function UnreadBadge({ count }: { count: number }) {
  if (count <= 0) return null
  return (
    <span
      aria-hidden="true"
      className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-s-red px-1 text-[10px] font-bold leading-none text-white ring-2 ring-canvas"
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

/* Notification bell, fixed top-right on the canvas (p5). */
function Bell({ count }: { count: number }) {
  const portal = useAuth((s) => s.portal)
  return (
    <NavLink
      to={portalPath(portal, '/notifications')}
      title="Notifications"
      aria-label={
        count > 0
          ? `Notifications, ${count} unread`
          : 'Notifications'
      }
      className="fixed right-5 top-4 z-20 flex h-10 w-10 items-center justify-center rounded-full text-royal hover:bg-white/60 print:!hidden"
    >
      <span className="relative flex items-center justify-center">
        <BellIcon size={24} />
        <UnreadBadge count={count} />
      </span>
    </NavLink>
  )
}

function MobileTabBar({
  user,
  menuOpen,
  onMenu,
  menuButtonRef,
}: {
  user: User
  menuOpen: boolean
  onMenu: () => void
  menuButtonRef: RefObject<HTMLButtonElement>
}) {
  const portal = useAuth((s) => s.portal)
  /*
   * ── Five tabs and the menu ─────────────────────────────────────────────
   *
   * This bar used to be the whole of navigation under lg, so its cap had to
   * hold every `mobile` entry or the one sliced off was gone. It is not the
   * whole any more: the last cell opens the rail as a drawer, and the drawer
   * holds every entry, the account menu with it. So a tab past the fifth is
   * demoted to the drawer rather than lost, and six cells is still the most a
   * 360px phone takes — 60px each, wider than the 44px minimum touch target,
   * with the 10px label still legible.
   */
  const items = navItemsFor(user, portal)
    .filter((i) => i.mobile && i.to)
    .slice(0, 5)
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-20 bg-royal pb-[env(safe-area-inset-bottom)] lg:hidden print:!hidden"
    >
      <ul className="grid" style={{ gridTemplateColumns: `repeat(${items.length + 1}, 1fr)` }}>
        {items.map((item) => (
          <li key={item.label}>
            <NavLink
              to={item.to!}
              className={({ isActive }) =>
                `flex h-(--tab-bar-h) flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium ${
                  isActive ? 'text-white' : 'text-white/65'
                }`
              }
            >
              <item.icon size={21} />
              {/* Same two-line box as the desktop rail. "Payment History" wraps,
                  and at the inherited 24px line-height that pushed the item past
                  the bar's 56px and clipped its icon off the top edge while the
                  other four sat 5px lower. */}
              <span className="flex h-6 items-center justify-center text-center leading-3">{item.label}</span>
            </NavLink>
          </li>
        ))}
        <li>
          {/*
            The icon alone, named for a screen reader: no new word on the
            bar. The empty label box keeps the bars on the same line as the
            other tabs' icons rather than centred a row lower.
          */}
          <button
            ref={menuButtonRef}
            type="button"
            aria-label="Menu"
            aria-expanded={menuOpen}
            aria-controls="app-rail"
            onClick={onMenu}
            className={`flex h-(--tab-bar-h) w-full flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium ${
              menuOpen ? 'text-white' : 'text-white/65'
            }`}
          >
            <MenuIcon size={21} />
            <span aria-hidden="true" className="h-6" />
          </button>
        </li>
      </ul>
    </nav>
  )
}

export function AppShell() {
  const user = useAuth((s) => s.user)
  // Hooks run before the early return: a conditional hook changes the order
  // between renders and React refuses the second one.
  const counts = useUnread()
  /*
   * The bell reads the store, not `counts.notifications`. `useUnread` feeds the
   * store on every poll, so this is the same number thirty seconds out of date
   * at worst — but the notifications page writes it directly the moment a row is
   * read, and only the store sees that. Reading the local copy here would leave
   * the badge lit on notifications the reader is looking at.
   */
  const unreadNotifications = useNotifications((s) => s.unread)
  const portal = useAuth((s) => s.portal)
  /*
   * ---- The warning belongs to the SESSION, not to one page ---------------
   *
   * "Pag open na pag open pa lang ng account ng business owner na yon, may
   * bubungad na agad na modal for warning" [client, 30 September 2026].
   *
   * It used to be raised by the dashboard, which meant an owner who landed
   * anywhere else - a notification link, a bookmark, a reload on the page they
   * were last reading - was never told. The shell wraps every screen a signed
   * in account can reach, so raising it here is the difference between "when
   * you open the account" and "if you happen to visit the home page".
   *
   * Dismissal lasts the session and is not persisted. Coming back tomorrow to
   * an account that is still barred is worth being told about again; coming
   * back to the same tab after reading the notice is not.
   */
  const [restrictionSeen, setRestrictionSeen] = useState(false)
  const { pathname, search } = useLocation()

  /*
   * ── The drawer (the rail below lg) ─────────────────────────────────────
   *
   * Closed by Escape, by the scrim, by any navigation, and by the window
   * growing past lg — where the rail is pinned and a scrim would be left
   * covering a page nobody can dismiss it from. While it is open the page
   * behind does not scroll and Tab stays inside it, the same contract as the
   * dialogs (useDialogKeyboard).
   */
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const railRef = useRef<HTMLElement>(null)

  useEffect(() => {
    setMenuOpen(false)
  }, [pathname, search])

  useEffect(() => {
    if (!menuOpen) return
    const wide = window.matchMedia('(min-width: 64rem)')
    if (wide.matches) {
      setMenuOpen(false)
      return
    }
    const rail = railRef.current
    const button = menuButtonRef.current
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        button?.focus()
        return
      }
      if (event.key !== 'Tab' || !rail) return
      const focusable = rail.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || !rail.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !rail.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    function onWide(event: MediaQueryListEvent) {
      if (event.matches) setMenuOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    wide.addEventListener('change', onWide)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    rail?.querySelector<HTMLElement>('a[href], button')?.focus()
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      wide.removeEventListener('change', onWide)
      document.body.style.overflow = overflow
    }
  }, [menuOpen])

  if (!user) return null
  const isOwner = user.permissions.includes('application.view_own')
  const restriction = user.restriction
  /*
   * Messages and notifications, and the paths beneath them. Everything else a
   * barred account asks for is answered with the conversation instead.
   *
   * Matched with a trailing slash as well as exactly, so a future
   * /messages/:id is inside the gate rather than outside it by accident.
   */
  const barred =
    restriction !== null &&
    !['/messages', '/notifications'].some(
      (open) => pathname === open || pathname.startsWith(`${open}/`),
    )

  return (
    /*
      `--tab-bar-h` is the phone tab bar's height, set once here and read by
      the bar's own cells and by anything that has to sit above the bar —
      the permits table's pinned scrollbar — so the two cannot drift apart.
      The bar adds the safe area beneath it; a reader of the variable adds
      `env(safe-area-inset-bottom)` the same way.
    */
    <div className="min-h-dvh bg-canvas [--tab-bar-h:3.5rem]">
      {restriction && !restrictionSeen && (
        <AccountRestrictedModal
          covers={restriction.covers}
          to={restrictionDestination(restriction)}
          onClose={() => setRestrictionSeen(true)}
        />
      )}
      <Rail
        user={user}
        unreadMessages={counts.messages}
        open={menuOpen}
        onNavigate={() => setMenuOpen(false)}
        railRef={railRef}
      />
      <Bell count={unreadNotifications} />
      {/* Everything fixed to the viewport is furniture, and a printed
          certificate should carry none of it. */}
      {/* A revoked permit is told in a modal on whichever screen opens next [client, 5 October 2026]. */}
      {isOwner && !restriction && <PermitRevokedModal />}
      {isOwner && (
        <div className="print:hidden">
          <ChatBubble />
        </div>
      )}

      <main className="min-h-dvh lg:pl-20 print:!pl-0">
        {/*
          * No "verify your email" banner here (tester item 99). It nagged on every
          * screen and claimed verification was required before submitting, which no
          * route actually enforces. Verification itself is untouched: the emailed
          * link still lands on /verify-email, and Profile still prints whether the
          * address is verified. If it ever becomes a real gate, block the action
          * that needs it — don't put the nag back on top of every page.
          */}
        {/*
          ── The foot of the page clears whatever is fixed over it ──────────

          `--shell-pb` is the bottom padding, and the one number the
          full-height Messages screens subtract from the viewport, so the two
          can never disagree. Under lg it clears the tab bar; an owner's pages
          also clear the chat bubble, which floats above the tab bar
          (bottom-20, 56px tall) and at the old 7rem sat 24px over the last
          row of every owner page — Pay Online, Download PDF, Reset Password,
          and the Send button on Messages. At lg the bubble drops to bottom-5
          and the same reasoning gives 6rem against 4rem — until the window is
          wide enough (1320px) that the centred column ends left of the
          bubble, and the desktop keeps the 4rem it always had.
        */}
        <div
          className={`mx-auto w-full max-w-6xl px-4 pb-(--shell-pb) pt-8 lg:px-10 print:!max-w-none print:!p-0 ${
            isOwner
              ? '[--shell-pb:9rem] lg:[--shell-pb:6rem] min-[82.5rem]:[--shell-pb:4rem]'
              : '[--shell-pb:7rem] lg:[--shell-pb:4rem]'
          }`}
        >
          {/*
            The one notice that does sit over every page [Login 6], and it earns
            the place item 99 took from the verification banner: it is true
            (the server's clock, the City's hours), it asks nothing, it closes
            for the visit, and it disappears on its own at 8 AM. The right margin
            keeps its dismiss button clear of the fixed bell, which sits over
            this corner on a phone.
          */}
          {/*
            Which account this is, on every staff page [Ken, 5 October 2026: "a
            title (visible on all pages) that displays which office or account a
            user is logged in"]. Offices by their code and name; the super admin,
            who has no office, by its role. Owners never see it.
          */}
          {!isOwner && (
            <p className="mb-4 mr-12 flex flex-wrap items-baseline gap-x-2 lg:mr-10 print:hidden">
              <span className="text-lg font-bold text-royal">
                {user.department ? user.department.code : 'Super Administrator'}
              </span>
              {user.department && <span className="text-sm text-ink-secondary">{user.department.name}</span>}
            </p>
          )}
          <OfficeHoursNotice audience={portal === 'public' ? 'owner' : 'staff'} className="mr-12 lg:mr-10" />
          {/* While the Debug page simulates renewal dates, every screen says so. */}
          <PretendDateBanner className="mr-12 lg:mr-10" />
          {/*
            ---- Nowhere else to go ------------------------------------------

            "The rest — ang mga application, renew, amend at marami pang iba —
            ay di accessible, dapat maayos muna yung pagka suspend o blacklisted
            nya" [client, 30 September 2026].

            Here rather than on each route, because the shell wraps every screen
            a signed-in account can reach and a guard per route is a list that
            drifts: the next screen somebody adds is barred by default this way,
            and has to be named to be let through.

            It REDIRECTS rather than rendering a refusal, and to the
            conversation the finding belongs to — which is the same instruction
            as the modal's button, for the reader who arrives by typing a path
            or following an old link rather than by pressing it.

            The rail offers none of these paths while a restriction stands, so
            in ordinary use this never fires. It is for the bookmark, the
            browser's back button, and the tab that was already open.
          */}
          {barred ? <Navigate to={restrictionDestination(restriction)} replace /> : <Outlet />}
        </div>
      </main>

      <MobileTabBar
        user={user}
        menuOpen={menuOpen}
        onMenu={() => setMenuOpen((open) => !open)}
        menuButtonRef={menuButtonRef}
      />
      {/* The drawer's scrim: under the rail (z-50), over everything else. */}
      {menuOpen && (
        <div
          aria-hidden="true"
          onClick={() => {
            setMenuOpen(false)
            menuButtonRef.current?.focus()
          }}
          className="fixed inset-0 z-40 bg-black/40 lg:hidden print:hidden"
        />
      )}
    </div>
  )
}
