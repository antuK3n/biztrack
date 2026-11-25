import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import type { ComponentType, ReactNode, SVGProps } from 'react'
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  BellIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  ClipboardIcon,
  ClockIcon,
  EyeIcon,
  FileTextIcon,
  MailIcon,
  PaymentsIcon,
  ShieldCheckIcon,
  XCircleIcon,
} from '../components/icons'
import { PageTitle } from '../components/ui/Proto'
import { EmptyState, ErrorState, SkeletonList } from '../components/ui/primitives'
import { STAFF_PREFIX, homePathFor, portalForPath, portalPath } from '../lib/api'
import type { Portal } from '../lib/api'
import { formatDateTime } from '../lib/format'
import { BPLO_ENQUIRY } from '../lib/nav'
import { notifications } from '../lib/resources'
import { useAsync } from '../lib/useAsync'
import type { Notification, User } from '../lib/types'
import { useAuth } from '../stores/auth'
import { useNotifications } from '../stores/notifications'

/*
 * Every row used to carry the same person-avatar glyph, which told the reader
 * nothing: a permit about to lapse looked exactly like a new message. The
 * mockup (`updated-gui/120.png`) gives each kind of news its own icon and
 * colour, so a list can be triaged at a glance instead of read line by line.
 *
 * Colour never carries the meaning on its own (PRODUCT.md, WCAG 2.1 AA): each
 * tone has a distinct glyph shape and the title says in words what happened.
 */

type Tone = 'warning' | 'pending' | 'success' | 'info'

/** Tinted disc, ring, and glyph per tone — all from the tokens in index.css. */
const TONES: Record<Tone, string> = {
  warning: 'bg-red-50 ring-red-200 text-red-600',
  pending: 'bg-amber-50 ring-amber-200 text-amber-800',
  success: 'bg-green-50 ring-green-200 text-green-700',
  info: 'bg-blue-50 ring-blue-100 text-royal',
}

type Glyph = ComponentType<SVGProps<SVGSVGElement> & { size?: number }>

/**
 * The status label a status-change notification is about.
 *
 * NotificationService writes the body as `{tracking} is now “{Label}”.`, so the
 * stage is in there — it just is not a field. Reading it back is a coupling to
 * that copy, and a deliberate one: the alternative is re-typing ten thousand
 * existing rows on a database with live testers in it. If the copy ever drifts,
 * the match fails and the row falls back to the neutral "update" styling, which
 * is the same thing every row looked like before this change.
 */
function statusLabelIn(body: string): string | null {
  return /is now [“"]([^”"]+)[”"]/.exec(body)?.[1] ?? null
}

/** Which icon and colour a notification gets, and why. */
function appearanceOf(n: Notification): { tone: Tone; Glyph: Glyph } {
  // Renewal reminders and lapse notices (r-integration-spec.md §3).
  if (n.type === 'expiry') {
    return { tone: 'warning', Glyph: AlertTriangleIcon }
  }

  // Change status [client, 5 October 2026]: each kind in its own colour.
  if (n.type === 'permit_rejected') return { tone: 'warning', Glyph: XCircleIcon }
  if (n.type === 'permit_suspended') return { tone: 'warning', Glyph: AlertTriangleIcon }
  if (n.type === 'permit_retired') return { tone: 'info', Glyph: XCircleIcon }
  if (n.type === 'permit_reactivated') return { tone: 'success', Glyph: CheckCircleIcon }

  // A revoked permit is enforcement, never a success. Older notices carried
  // the generic `decision` type and showed a green tick; the title catches them.
  if (n.type === 'permit_revoked' || (n.type === 'decision' && /revoked/i.test(n.title))) {
    return { tone: 'warning', Glyph: XCircleIcon }
  }

  if (n.type === 'decision') {
    return /reject/i.test(n.title)
      ? { tone: 'warning', Glyph: XCircleIcon }
      : { tone: 'success', Glyph: CheckCircleIcon }
  }

  if (n.type === 'issuance') {
    return { tone: 'success', Glyph: ShieldCheckIcon }
  }

  if (n.type === 'status_change') {
    switch (statusLabelIn(n.body)) {
      case 'Approved':
        return { tone: 'success', Glyph: CheckCircleIcon }
      case 'Rejected':
      case 'Cancelled':
        return { tone: 'warning', Glyph: XCircleIcon }
      /*
       * Both spellings, deliberately.
       *
       * The statuses were renamed to the LGU's vocabulary — "Awaiting payment"
       * became "Pending Payment", "Under review" became "For Approval" — but a
       * notification body is a sentence written at the time it was sent, and
       * thousands of them are already sitting in the database saying the old
       * words. Matching only the new ones would have quietly greyed out every
       * notification a live tester had already received, which is exactly the
       * kind of regression a rename is expected not to cause. Old rows keep
       * their icon; new rows get the same icon under the new name.
       */
      case 'Returned':
      case 'Returned for revision':
        // Waiting on the applicant, not on the office — worth flagging.
        return { tone: 'pending', Glyph: AlertCircleIcon }
      case 'For Inspection':
      case 'For inspection':
        return { tone: 'pending', Glyph: ClockIcon }
      case 'Pending Payment':
      case 'Awaiting payment':
        return { tone: 'pending', Glyph: PaymentsIcon }
      case 'For Approval':
      case 'Under review':
        return { tone: 'pending', Glyph: EyeIcon }
      default:
        // Submitted, Draft, and anything the copy stops matching.
        return { tone: 'info', Glyph: FileTextIcon }
    }
  }

  /*
   * The LGU has changed this business's standing.
   *
   * Not left to the default: a suspension is the heaviest thing this system
   * does to a citizen, and rendering it in the same neutral grey bell as a
   * routine update is how the one notice an owner must act on gets scrolled
   * past. A restoration is the same event with the opposite sign, so it is
   * told apart by the title rather than flattened into the same warning.
   */
  if (n.type === 'account_status') {
    return /restored/i.test(n.title)
      ? { tone: 'success', Glyph: CheckCircleIcon }
      : { tone: 'warning', Glyph: AlertTriangleIcon }
  }

  // Cases moved onto an officer by the super admin — their queue changed
  // without them doing anything, which is worth a distinct icon.
  if (n.type === 'assignment') {
    return { tone: 'info', Glyph: ClipboardIcon }
  }

  // An officer is asking the applicant for something: their move.
  if (n.type === 'request') {
    return { tone: 'pending', Glyph: ClipboardIcon }
  }
  if (n.type === 'fee') {
    return { tone: 'pending', Glyph: PaymentsIcon }
  }
  if (n.type === 'message') {
    return { tone: 'info', Glyph: MailIcon }
  }

  return { tone: 'info', Glyph: BellIcon }
}

/*
 * ── Where a stored link actually takes THIS reader (issue #98) ──────────────
 *
 * A notification link is a string written months ago by a server that did not
 * know who would click it, and the app it lands in is TWO sites on one origin:
 * the citizen one at the root, the LGU one under `/staff`. lib/api.ts keys the
 * session token by which of the two the address bar is on, so a `/`-rooted path
 * followed by a signed-in officer lands somewhere their token is never sent —
 * the first request 401s and the interceptor drops them on the citizen sign-in
 * page. A path that matches no route at all is worse and quicker: App.tsx's
 * catch-all is `NotFoundRedirect`, which goes straight to a sign-in page.
 *
 * Either way the officer sees a login screen, which is indistinguishable from
 * having been logged out. Their staff session is untouched and still valid.
 *
 * NotificationService writes portal-correct links now, but that only helps rows
 * written from here on. The database holds thousands of links from before the
 * portal split and from before `/track` and `/review` were retired, and they
 * are the ones testers are clicking today. Rewriting them in a migration would
 * fix one database — the tunnel's — and leave every other copy, so the reader
 * resolves them instead. This is the same trade `statusLabelIn` above makes,
 * and for the same reason.
 */

/** Prefixes that were written into rows before the routes they named existed. */
const RETIRED_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['/track', '/applications'],   // citizen filing detail, never a route
  ['/review', '/staff/queue'],   // officer review screen, never a route
  ['/queue', '/staff/queue'],    // officer review screen, before the portal split
]

/** Screens both sites mount, which differ only by the prefix. */
const SHARED_SCREENS = ['/dashboard', '/messages', '/notifications', '/profile', '/settings', '/requests']

/**
 * The address of whatever a stored link is ABOUT, on the site this reader is on.
 *
 * Deliberately total: every input returns somewhere this reader can actually
 * open, falling back to their own home rather than to a path that would sign
 * them out. A notification that lands on the wrong screen is a nuisance; one
 * that lands on a login form costs the reader their place and their trust in
 * the rest of the list.
 */
function notificationHref(link: string, portal: Portal, type: string): string {
  // Only our own absolute paths. `//host` is a path to React Router and an
  // origin to the browser, and nothing here should ever leave the app.
  if (!link.startsWith('/') || link.startsWith('//')) return homePathFor(portal)

  let path = link
  for (const [retired, current] of RETIRED_PREFIXES) {
    if (path === retired || path.startsWith(`${retired}/`)) {
      path = current + path.slice(retired.length)
      break
    }
  }

  /*
   * An owner's message and requirement notices, written before 10 November
   * 2026, when they pointed at the filing's Application Status page — which
   * shows neither the message nor the requirement. NotificationService now
   * writes `/messages?application={id}` and `/requests?request={id}` (client,
   * 10 November 2026); rows already stored are re-pointed here, for the reason
   * the note above gives for not rewriting them in a migration.
   *
   * By the row's TYPE, not by the path alone: `/applications/{id}` is also, and
   * still, the right address for a status, inspection, office-note or
   * rejection notice. Owner's site only — the same rows read by an officer go
   * to their review below, as they always have. An old requirement row does
   * not carry the request's number, so it opens the list rather than the one.
   */
  if (portal === 'public') {
    const statusPage = /^\/applications\/(\d+)$/.exec(path)
    if (statusPage && type === 'message') return `/messages?application=${statusPage[1]}`
    if (statusPage && type === 'request') return '/requests'
  }

  // Already on the reader's site: leave it whole, subpaths and all. Only the
  // citizen tree has those (`/applications/{id}/pay`, `/…/clearances`) and
  // collapsing them would land the reader one screen short of the news.
  if (portalForPath(path) === portal) return path

  /*
   * Crossing over, so the SUBJECT has to be re-addressed rather than re-prefixed
   * — `/staff/applications/{id}` is nobody's route. One filing has two screens:
   * the applicant's detail page and the reviewer's queue entry. The officer form
   * carried an application id into a route that binds an assignment, which
   * ReviewPage resolves against the office's own queue after a 404 (see the note
   * there); it is what NotificationService wrote for officers from commit
   * c922a8a until 21 October 2026, when officer notices began naming the
   * office's own review. Rows written before then still arrive here.
   */
  const filing = /^(?:\/staff\/queue|\/applications)\/(\d+)/.exec(path)
  if (filing) {
    if (portal === 'public') return `/applications/${filing[1]}`
    if (portal === 'staff') return `${STAFF_PREFIX}/queue/${filing[1]}`
    /*
     * The super admin's portal has neither screen, and that is not an oversight
     * in this function [item #107 added the third portal]. They hold no
     * `application.view_own` and no `application.review` — Track is not their
     * job — so there is no filing screen on their site to re-address this to.
     * Home, like any other news with no equivalent, rather than a path whose
     * token lives on somebody else's site.
     */
    return homePathFor(portal)
  }

  const shared = SHARED_SCREENS.find((screen) => path === screen || path === `${STAFF_PREFIX}${screen}`)
  if (shared) return portalPath(portal, shared)

  // Citizen-only news reaching a staff account, or the reverse: there is no
  // equivalent screen to send them to, so send them somewhere real.
  return homePathFor(portal)
}

/*
 * A restriction notice is the one row that has to carry an action.
 *
 * Its body ends "If you believe this is a mistake, message the City BPLO", and
 * its link goes to /dashboard — which raises the pop-up that said the same
 * thing and, until now, also offered no way to do it. The owner was sent in a
 * circle by two screens agreeing with each other.
 *
 * A restoration is deliberately excluded. It is the same event with the
 * opposite sign, there is nothing to appeal, and an "appeal" button under good
 * news reads as though something is still wrong.
 */
function offersAppeal(n: Notification): boolean {
  return n.type === 'account_status' && !/restored/i.test(n.title)
}

function NotificationIcon({ notification }: { notification: Notification }) {
  const { tone, Glyph } = appearanceOf(notification)

  return (
    <span
      aria-hidden="true"
      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ring-1 ring-inset ${TONES[tone]}`}
    >
      <Glyph size={22} />
    </span>
  )
}

/**
 * The empty state has to speak to whoever is reading it. An officer is not
 * waiting on "your applications, payments, and permits"; they are waiting on
 * work arriving in their queue.
 */
function emptyStateFor(user: User | null): string {
  const can = (permission: string) => user?.permissions.includes(permission) ?? false
  if (can('user.manage')) {
    return 'System alerts, officer assignments, and escalations will show up here.'
  }
  if (can('application.review')) {
    return 'Applications routed to your office, applicant replies, and inspection updates will show up here.'
  }
  return 'Updates about your applications, payments, and permits will show up here.'
}

export function NotificationsPage() {
  const { data, loading, error, reload, setData } = useAsync(() => notifications.list(), [])
  const [markingAll, setMarkingAll] = useState(false)
  const user = useAuth((s) => s.user)
  // Which of the two sites this tab is on, and therefore which token its
  // requests carry. Every link below is resolved against it.
  const portal = useAuth((s) => s.portal)
  const emptyDescription = emptyStateFor(user)
  const items: Notification[] = data?.data ?? []
  const unread = data?.unread ?? 0
  const setUnread = useNotifications((s) => s.setUnread)

  /*
   * This page's own count is the freshest one in the app — it was just fetched
   * with the list — so it seeds the badge rather than waiting for the poller's
   * next tick. It also corrects the badge after somebody reads a notification in
   * another tab: this fetch sees the true figure, the store may not have yet.
   */
  useEffect(() => {
    if (data) setUnread(data.unread)
  }, [data, setUnread])

  /*
   * Both handlers below tell the shared store as well as their own state.
   *
   * The bell's badge reads that store, and it is refreshed by a 30-second
   * poller. Without these two lines, marking everything read here would leave a
   * count sitting over the bell for up to half a minute — on the one screen that
   * has just finished proving it wrong. Setting it directly is not a duplicate
   * of the poll; it is the answer arriving before the question is next asked.
   */
  async function markAll() {
    setMarkingAll(true)
    try {
      await notifications.readAll()
      setData((prev) =>
        prev
          ? { data: prev.data.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })), unread: 0 }
          : prev!,
      )
      setUnread(0)
    } finally {
      setMarkingAll(false)
    }
  }

  async function markOne(n: Notification) {
    if (n.read_at) return
    try {
      await notifications.read(n.id)
      setData((prev) =>
        prev
          ? {
              data: prev.data.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)),
              unread: Math.max(0, prev.unread - 1),
            }
          : prev!,
      )
      setUnread(unread - 1)
    } catch {
      // Non-fatal: reading is best-effort.
    }
  }

  return (
    <div>
      <PageTitle
        right={
          unread > 0 ? (
            <button
              type="button"
              onClick={markAll}
              disabled={markingAll}
              className="pb-1 text-sm font-semibold text-royal hover:underline disabled:opacity-60"
            >
              Mark all as read
            </button>
          ) : undefined
        }
      >
        Notifications
      </PageTitle>

      {loading ? (
        <SkeletonList rows={4} />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : items.length === 0 ? (
        <EmptyState icon={BellIcon} title="No notifications" description={emptyDescription} />
      ) : (
        <ul className="flex flex-col gap-4">
          {items.map((n) => {
            const unreadRow = !n.read_at

            /*
             * ── Telling read from unread, which the list could not do ───────
             *
             * Every row was `bg-white shadow-card` with a bold title, read or
             * not. The ONLY difference was an `sr-only` "(unread)" — so a screen
             * reader was told and a sighted reader was not, which is the
             * accessibility trade backwards: the accessible name was carrying a
             * distinction the design never made.
             *
             * Gmail's convention, adapted to this palette. The page is canvas
             * (#d1dbeb) and cards are white, so "forward" is white and
             * "recessed" is the tint: unread rows keep the white card and its
             * shadow, read rows drop to `royal-tint` and lose the lift. On a
             * blue-grey page that reads as settled rather than as disabled.
             *
             * ── Three carriers, so it is never colour alone ─────────────────
             *
             * DESIGN.md's rule, and a list where one third of the rows differ
             * only by background is exactly what it is for:
             *
             *   1. WEIGHT — bold title unread, medium and muted read. Survives
             *      greyscale, survives every kind of colour blindness.
             *   2. THE DOT — a filled royal disc before the title, present only
             *      when unread. A shape, not a shade.
             *   3. THE ACCENT BAR — a royal left border, transparent when read
             *      so the text still lines up and rows do not jump 4px as they
             *      are opened.
             *
             * The `sr-only` "(unread)" stays. It is now saying the same thing as
             * the visuals rather than standing in for them.
             */
            /*
             * ── The date goes under the text on a phone ────────────────────
             *
             * Icon, text, date and chevron used to share one row at every
             * width, with the date never shrinking. At 360px the date and the
             * icon took everything and the text column was squeezed to
             * nothing: each notification showed its date and no title and no
             * message at all. Below sm the date now sits under the message;
             * from sm up the row is exactly what it was.
             */
            const row: ReactNode = (
              <div className="flex items-center gap-4 px-5 py-4">
                <NotificationIcon notification={n} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1">
                  <p
                    className={`flex items-center gap-2 truncate text-[15px] ${
                      unreadRow ? 'font-bold text-ink' : 'font-medium text-ink-secondary'
                    }`}
                  >
                    {unreadRow && (
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full bg-royal"
                      />
                    )}
                    <span className="truncate">{n.title}</span>
                    {unreadRow && <span className="sr-only"> (unread)</span>}
                  </p>
                  <p
                    className={`mt-0.5 truncate text-sm ${
                      unreadRow ? 'text-ink-secondary' : 'text-ink-muted'
                    }`}
                  >
                    {n.body}
                  </p>
                </div>
                <span className="shrink-0 text-sm italic text-ink-muted">{formatDateTime(n.created_at)}</span>
                </div>
                <ChevronRightIcon size={18} className="shrink-0 text-ink-secondary" />
              </div>
            )
            const shell = `overflow-hidden rounded-xl border-l-4 ${
              unreadRow ? 'border-royal bg-white shadow-card' : 'border-transparent bg-royal-tint'
            }`
            return (
              <li key={n.id} onClick={() => markOne(n)} className={shell}>
                {n.link ? (
                  <Link to={notificationHref(n.link, portal, n.type)} className="block transition-shadow hover:shadow-raised">
                    {row}
                  </Link>
                ) : (
                  <div className="transition-shadow hover:shadow-raised">{row}</div>
                )}
                {/*
                  Outside the row's own link, never inside it. An anchor within
                  an anchor is invalid, and browsers recover from it by closing
                  the outer one early — which would put half the row outside the
                  link it is supposed to be part of.
                */}
                {offersAppeal(n) && (
                  <div className="border-t border-line px-5 py-3">
                    <Link
                      to={BPLO_ENQUIRY}
                      className="inline-flex items-center gap-2 rounded-full bg-royal px-4 py-1.5 text-xs font-semibold text-white hover:bg-royal-hover"
                    >
                      <MailIcon size={15} aria-hidden="true" />
                      Message the City BPLO
                    </Link>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
