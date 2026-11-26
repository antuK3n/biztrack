import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { SVGProps } from 'react'
import { ArrowLeftIcon, CheckCircleFilledIcon, DownloadIcon, UploadIcon } from '../components/icons'
import { TinInput } from '../components/TinInput'
import { TIN_ERROR, tinValid } from '../lib/fieldRules'
import {
  ACCEPT_ATTR,
  ACCEPTED_FILES_NOTE,
  prepareUpload,
  useUploadConverting,
} from './applicant/uploads'
import { EmptyState, ErrorState, SkeletonList } from '../components/ui/primitives'
import {
  FieldLabel,
  PageTitle,
  PillButton,
  ProtoCard,
  ProtoModal,
  SortFilter,
  StatusChip,
  inputCls,
} from '../components/ui/Proto'
import { toApiError } from '../lib/api'
import { businessName, formatDate, formatDateTime } from '../lib/format'
import { applications, documents, requests } from '../lib/resources'
import { REQUIREMENT_CHIP_TONE, REQUIREMENT_ROW_TONE } from '../lib/status'
import { useAsync } from '../lib/useAsync'
import { useAuth } from '../stores/auth'
import type {
  ApplicationListItem,
  OfficeStatusOption,
  OfficerRequest,
  RequestStatus,
} from '../lib/types'

/*
 * Other Requirements — PDF p23–25, now wired to the real /requests feed.
 * Owner view: read a request letter, then respond (textarea + optional file).
 * A request accepts MANY responses — one requirement often needs several
 * uploads or a follow-up note — so replies render as a chronological thread
 * and stay open until the officer closes the request.
 * Officer view (request.create): the same list plus a "Request" compose modal
 * and fulfil/reject close actions on submitted requests.
 *
 * On recipients (checklist item 89, "the admin should choose who will receive
 * this"): the composer names the recipient and does not offer to change it,
 * because there is nothing to change it to. A request is answered through
 * `POST /requests/{id}/respond`, gated on `request.respond` — a permission the
 * business_owner role holds and no office role does — and the list scoping in
 * OfficerRequestController::index hands an owner the requests on their own
 * filings. So the recipient is the applicant, always, and it moves only when
 * the chosen application does. A picker offering an office would be a control
 * that cannot do what it says: the request would arrive nowhere, be answerable
 * by nobody, and notify the applicant regardless.
 *
 * Routing a requirement to another OFFICE is a real feature and this is not it.
 * It needs `officer_requests.recipient_user_id` / `recipient_department_id`,
 * `request.respond` for office roles, and scoping + notification rewrites — a
 * schema change, not a select element. Item 57 gave the admin the FROM side and
 * that control is real; this is the TO side, and the honest version of it is a
 * name rather than a choice.
 */

/*
 * `created_by` and `application` are nullable on the wire and were read
 * straight through.
 *
 * OfficerRequestResource emits `created_by: null` for a request whose officer
 * has left (User soft-deletes) and `application: null` for one whose filing has
 * gone (Application soft-deletes). Both are the documented shape, not a fault.
 * With no error boundary above this route, either one threw on the first field
 * the screen prints and blanked the whole page rather than one row — the same
 * failure `business: null` caused in the composer, and the reason
 * `businessName()` exists. Naming what is missing is also the useful answer:
 * an officer chasing a stalled requirement needs to know the filing behind it
 * was removed, which is usually why it stalled.
 */
function senderName(request: OfficerRequest): string {
  /*
   * ---- A missing author is usually not a missing person ---------------------
   *
   * This read "Officer removed from register" for every request with no
   * `created_by`, on the note above that a null author means the officer has
   * left. That is one of its two causes, and the rarer one.
   *
   * The other is that NOBODY wrote it. `WorkflowService` raises the DENR
   * follow-ups the moment a City Environmental Certificate is issued, with
   * `requested_by_user_id => null` set deliberately — the City requires the
   * document, no officer typed the request. Those are every DENR requirement
   * in the system, which is to say every requirement a CENRO applicant is
   * likely to open.
   *
   * So an applicant chasing a CNC was told an officer had left the LGU, about
   * a requirement no officer was ever assigned to. The office is the honest
   * answer in BOTH cases: it is the body that requires the document whether or
   * not the person who recorded it is still there, and it is already known —
   * `department_id` is set on the same row.
   *
   * The literal survives only where nothing else is left to name.
   */
  return (
    request.created_by?.name ??
    request.from_office?.name ??
    request.created_by?.department ??
    'Officer removed from register'
  )
}

/** Was this requirement raised by a person, or by the City itself? */
function hasNamedAuthor(request: OfficerRequest): boolean {
  return Boolean(request.created_by?.name)
}

const STATUS_DOT: Record<RequestStatus, string> = {
  pending: 'bg-s-orange',
  needs_resubmission: 'bg-s-orange',
  submitted: 'bg-royal',
  fulfilled: 'bg-s-green',
  rejected: 'bg-s-red',
}

function StatusDot({ status, label }: { status: RequestStatus; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-secondary">
      <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[status] ?? 'bg-line'}`} aria-hidden="true" />
      {label}
    </span>
  )
}

/** Blue avatar circle with a white person glyph. */
function AvatarCircle({ size = 'md' }: { size?: 'md' | 'sm' }) {
  const cls = size === 'sm' ? 'h-10 w-10' : 'h-12 w-12'
  return (
    <span
      aria-hidden="true"
      className={`flex ${cls} shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#7796c5]`}
    >
      <svg viewBox="0 0 24 24" className="mt-2 h-full w-full fill-white">
        <circle cx="12" cy="8" r="4" />
        <path d="M12 13.5c-4.4 0-7 2.6-7 6.5h14c0-3.9-2.6-6.5-7-6.5Z" />
      </svg>
    </span>
  )
}

function ShareIcon({ size = 22, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M12 14V3.5M8 7l4-3.5L16 7" />
      <path d="M5 11v8.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V11" />
    </svg>
  )
}

/*
 * ── The field a system requirement asks for ───────────────────────────────
 *
 * Client, 5 October 2026: *"Remember the sending of TIN and DENR in Other
 * Requirements? Can you make them show a field instead of a 'Response'
 * thingy? So that submitting them will transport them directly to the
 * database (just like a field in the Return function)."*
 *
 * So these two get the Returned function's shape — one labelled control of
 * the right kind and a single Submit — in place of the message box and
 * paperclip, which let an applicant send a sentence where a TIN was wanted
 * and a file under no name where a DENR permit was. The API decides which
 * field (`answer_field`); every other requirement keeps the free reply.
 *
 * No confirm dialog, unlike the free reply: that one exists to show back a
 * file picked blind among several. Here the TIN is on screen in its boxes
 * and the one file is named in its slot, and either can be sent again until
 * the office approves it.
 */
function SystemAnswer({
  request,
  field,
  onUpdated,
}: {
  request: OfficerRequest
  field: NonNullable<OfficerRequest['answer_field']>
  onUpdated: (updated: OfficerRequest) => void
}) {
  // A TIN sent back is put in the boxes to correct, not retyped from nothing.
  const [tin, setTin] = useState(field.kind === 'tin' ? (request.response_body ?? '') : '')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const converting = useUploadConverting()
  const errorId = `answer-error-${request.id}`

  /*
   * Checked and, for a HEIC or TIFF, converted the moment it is chosen
   * (18 October 2026) — so the tile names the file that will actually be
   * sent, and a file that cannot be read is refused before Submit, not by it.
   */
  async function choose(chosen: File | null) {
    setError(null)
    if (chosen === null) return
    setBusy(true)
    const prepared = await prepareUpload(chosen)
    setBusy(false)
    if (prepared.error !== undefined) {
      setFile(null)
      setError(prepared.error)
      return
    }
    setFile(prepared.file)
  }

  async function submit() {
    if (busy) return
    const problem =
      field.kind === 'tin'
        ? tinValid(tin)
          ? null
          : TIN_ERROR
        : file
          ? null
          : 'Choose a file to upload.'
    setError(problem)
    if (problem) return

    setBusy(true)
    try {
      onUpdated(
        field.kind === 'tin'
          ? await requests.answerTin(request.id, tin)
          : await requests.answerDocument(request.id, file!),
      )
      setFile(null)
    } catch (err) {
      setError(toApiError(err).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      {field.kind === 'tin' ? (
        <TinInput
          value={tin}
          onChange={(v) => {
            setTin(v)
            if (error) setError(null)
          }}
          error={error ?? undefined}
          errorId={errorId}
        />
      ) : (
        /* The documentary-requirement dropzone, as on the office checklists. */
        <label
          className={`flex cursor-pointer items-center gap-3 rounded-lg border-2 border-dashed border-input-border bg-input/50 px-5 py-3.5 transition-colors hover:bg-input ${
            busy ? 'pointer-events-none opacity-60' : ''
          }`}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-input-border bg-white text-royal">
            <UploadIcon size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-ink">
              Upload your {field.label}
              <span className="ml-1 text-s-red" aria-hidden="true">*</span>
            </span>
            <span className="mt-0.5 block truncate text-xs text-ink-muted">
              {busy && converting ? 'Converting…' : file ? file.name : ACCEPTED_FILES_NOTE}
            </span>
          </span>
          {file && (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold text-s-green">
              <CheckCircleFilledIcon size={16} /> Chosen
            </span>
          )}
          <input
            type="file"
            accept={ACCEPT_ATTR}
            className="sr-only"
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => {
              void choose(e.target.files?.[0] ?? null)
              // Let the same file be picked again after a refusal.
              e.target.value = ''
            }}
          />
        </label>
      )}

      {error && (
        <p id={errorId} role="alert" className="text-xs font-medium text-s-red">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <PillButton
          aria-disabled={busy || undefined}
          onClick={() => void submit()}
          className="px-9 aria-disabled:opacity-60"
        >
          {busy ? 'Submitting…' : 'Submit'}
        </PillButton>
        {request.awaits_office && (
          <p className="text-sm text-ink-secondary">Sent. You can correct it until it is approved.</p>
        )}
      </div>
    </div>
  )
}

/* ── Letter view (PDF p24–25) ─────────────────────────────────────────── */
function LetterView({
  request,
  isOfficer,
  officeStatuses,
  onBack,
  onUpdated,
}: {
  request: OfficerRequest
  isOfficer: boolean
  /** What this office may set the status to, and the words for it. From the API. */
  officeStatuses: OfficeStatusOption[]
  onBack: () => void
  onUpdated: (updated: OfficerRequest) => void
}) {
  const [replying, setReplying] = useState(false)
  const [replyText, setReplyText] = useState('')
  const [replyFile, setReplyFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /* Why the file just picked for the reply was refused, shown beside Attach. */
  const [attachError, setAttachError] = useState<string | null>(null)
  const converting = useUploadConverting()

  /*
   * The reply's document goes through the same rule as every documentary
   * upload (uploads.ts): it had only the picker's `accept` list, so a renamed
   * or oversized file was discovered by the API after Send. A HEIC or TIFF is
   * converted here, and `busy` holds Send while it is.
   */
  async function attachReply(chosen: File | null) {
    setAttachError(null)
    if (chosen === null) return
    setBusy(true)
    const prepared = await prepareUpload(chosen)
    setBusy(false)
    if (prepared.error !== undefined) {
      setAttachError(prepared.error)
      return
    }
    setReplyFile(prepared.file)
  }

  /*
   * The status the office is PROPOSING, and why. '' means nothing is being
   * decided and the dialog is shut.
   *
   * Approving used to skip this: "Mark Approved" closed the requirement on
   * one press, with nothing between the pointer and a decision the applicant
   * cannot appeal from this screen. The other two verdicts already asked, so
   * the one that ENDS the matter was the one that asked nothing [client, 28
   * September 2026: a confirmation on every major decision].
   */
  const [nextStatus, setNextStatus] = useState<RequestStatus | ''>('')
  const [reason, setReason] = useState('')
  /*
   * Raised when Confirm is pressed with nothing written where words are
   * required. Not `disabled` on the button: a disabled control is skipped by
   * the tab order, so the one thing that would explain the hold-up is the one
   * thing a screen-reader user never reaches (WCAG 3.3.1/3.3.3). The button
   * stays pressable and says what is missing when pressed.
   */
  const [reasonMissing, setReasonMissing] = useState(false)

  // The owner's submission, held for confirmation before it goes.
  const [confirmingResponse, setConfirmingResponse] = useState(false)

  const tone = REQUIREMENT_CHIP_TONE[request.status] ?? 'tint-gray'
  const thread = request.responses ?? []
  /*
   * Taken from the API's own answer, not re-derived from the status string.
   *
   * This read `status === 'pending' || status === 'submitted'`, which silently
   * excluded `needs_resubmission` — so after an office sent a document back
   * asking for a clearer copy, the owner had no button to send one. The API
   * accepted the resubmission the whole time; the screen just never offered it,
   * which is the worst shape for this bug to take because nothing errors.
   */
  const canRespond = !isOfficer && request.accepts_response
  /*
   * The office may set the status whenever, not only while a submission is in
   * the queue. It used to be gated on `awaits_office`, so an approval clicked
   * on the wrong row was permanent and a requirement raised by mistake could
   * never be put back — there was no control on screen that could undo either.
   */
  const canSetStatus = isOfficer

  // The verdict under confirmation, in the API's own words.
  const statusWord = officeStatuses.find((o) => o.value === nextStatus)?.label ?? nextStatus
  const approving = nextStatus === 'fulfilled'
  /*
   * ---- Which decisions are allowed to be red --------------------------
   *
   * Green for approving, red for rejecting, blue for everything else.
   *
   * The dialog took its colour from "is this an approval", so putting a
   * requirement back to Pending - an undo, the gentlest thing an office can
   * do here - opened under the same red banner as refusing a document.
   * DESIGN.md: red means STOP, and a colour that means stop everywhere means
   * nothing anywhere. Reverting is not a stop.
   */
  const decisionTone = approving ? 'green' : nextStatus === 'rejected' ? 'red' : 'blue'

  async function submitResponse() {
    setBusy(true)
    setError(null)
    try {
      const updated = await requests.respond(request.id, replyText.trim(), replyFile)
      onUpdated(updated)
      setConfirmingResponse(false)
      setReplying(false)
      setReplyText('')
      setReplyFile(null)
    } catch (err) {
      setError(toApiError(err).message)
    } finally {
      setBusy(false)
    }
  }

  /*
   * Approve, or send it back.
   *
   * "Reject" here means `needs_resubmission`, not the terminal `rejected`:
   * "Do NOT mark the requirement as completed after rejection ... the
   * requirement should remain active until the Admin approves a valid
   * submission." Turning down a DOCUMENT is not the same act as withdrawing a
   * REQUIREMENT, and only the second one ends the matter — so only the first is
   * offered on this screen.
   */
  async function setStatus(outcome: RequestStatus, remarks?: string) {
    setBusy(true)
    setError(null)
    try {
      onUpdated(await requests.close(request.id, outcome, remarks))
      setNextStatus('')
      setReason('')
      setReasonMissing(false)
    } catch (err) {
      setError(toApiError(err).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={onBack}
        className="tap-44 mb-4 inline-flex items-center gap-2 text-sm font-semibold text-ink-secondary hover:text-ink"
      >
        <ArrowLeftIcon size={18} /> Other Requirements
      </button>

      <div className="rounded-2xl bg-white px-6 py-8 shadow-card sm:px-10">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-ink/40 pb-3">
          <h1 className="text-3xl font-bold text-ink">{request.subject}</h1>
          <StatusChip tone={tone}>{request.status_label}</StatusChip>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <AvatarCircle />
            <div>
              <span className="block text-lg font-bold text-ink">{senderName(request)}</span>
              {/*
               * The office the composer attributed this to, which is not always
               * the requester's own — the super admin has none and picks one.
               * `created_by.department` is the fallback for rows written before
               * the picker existed.
               */}
              {/*
                Only when it is a SECOND fact. Where no officer is named the
                line above is already the office, and repeating it under itself
                reads as a stutter rather than as context.
              */}
              {hasNamedAuthor(request) &&
                (request.from_office?.name ?? request.created_by?.department) && (
                  <span className="block text-xs italic text-ink-muted">
                    {request.from_office?.name ?? request.created_by?.department}
                  </span>
                )}
              {/*
                And where there is none, say which it is. "Requested
                automatically" tells the applicant there is nobody at the other
                end of this particular row to have chased it — the answer to
                "who do I talk to" is the office named above, through Messages.

                Only the DENR rows are raised when a certificate is issued
                (WorkflowService::raiseDenrRequirements). The Other Requirement
                rules (`rule.*`) are raised at submission and the TIN question
                when BPLO accepts the form, so on those the certificate line
                was simply untrue (tester, 5 October 2026). Told apart by
                `system_key` since the DENR rows were given one the same day;
                it was the title before, which an officer can type by hand.
              */}
              {!hasNamedAuthor(request) && (
                <span className="block text-xs italic text-ink-muted">
                  {request.system_key?.startsWith('denr.')
                    ? 'Requested automatically when your certificate was issued'
                    : 'Raised automatically from your application'}
                </span>
              )}
            </div>
          </div>
          <span className="text-sm italic text-ink-muted">{formatDateTime(request.created_at)}</span>
        </div>

        {/*
         * Addressed to, on the letter itself. An officer who has sent a dozen of
         * these needs to see which one went to whom without opening the filing,
         * and the applicant reading it should see their own name on it — a
         * letter with no addressee reads like a broadcast.
         */}
        <p className="mt-4 text-sm text-ink-secondary sm:pl-16">
          <span className="font-semibold text-ink">To:</span>{' '}
          {request.recipient?.name ?? 'The business owner on file'}
          <span className="text-ink-muted"> · applicant</span>
        </p>

        {/*
          What this requirement IS, before what it says.

          The letter used to open straight into the body text, with the business
          only mentioned in a grey "re ..." line. An owner with two shops could
          not tell at a glance which one a Health Certificate was for, and the
          deadline and the office's reference file had nowhere to appear at all.
        */}
        <dl className="mt-6 grid gap-x-6 gap-y-3 rounded-xl bg-canvas px-5 py-4 sm:ml-16 sm:grid-cols-2">
          <div>
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Business</dt>
            <dd className="text-sm font-bold text-ink">
              {businessName(
                request.application?.business_name ? { name: request.application.business_name } : null,
              )}
            </dd>
          </div>
          <div>
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Business No.</dt>
            <dd className="tnum text-sm font-bold text-ink">
              {request.application?.tracking_id || 'Draft — not yet filed'}
            </dd>
          </div>
          {/*
            Dropped when the header above IS the office — which is every
            requirement the City raised for itself. Printing "City Environment
            and Natural Resources Office" twice within two inches, once as who
            is asking and once as the requesting office, is one fact wearing
            two labels; the reader checks the second against the first, finds
            it identical, and has learnt nothing for the trip.

            It stays wherever an officer is named above, because there it
            answers a question the name does not: which office they were
            writing for.
          */}
          {hasNamedAuthor(request) && (
            <div>
              <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
                Requesting office
              </dt>
              <dd className="text-sm font-bold text-ink">
                {request.from_office?.name ?? request.created_by?.department ?? '—'}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Deadline</dt>
            <dd className="text-sm font-bold text-ink">
              {request.due_date ? formatDate(request.due_date) : 'No deadline set'}
            </dd>
          </div>
        </dl>

        <div className="mt-6 space-y-3 pl-0 text-[15px] leading-relaxed text-ink sm:pl-16">
          <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Instructions</p>
          <p className="whitespace-pre-wrap">{request.body || 'No instructions were given.'}</p>

          {request.additional_remarks && (
            <div className="rounded-xl bg-input px-5 py-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                Additional remarks
              </p>
              <p className="mt-1 whitespace-pre-wrap text-sm">{request.additional_remarks}</p>
            </div>
          )}

          {request.reference && (
            <button
              type="button"
              onClick={() => requests.viewReference(request.id, window.open('', '_blank'))}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-royal underline hover:text-royal-hover"
            >
              <DownloadIcon size={16} />
              {request.reference.name ?? 'Reference file'}
            </button>
          )}
        </div>

        {/*
          The office's verdict on the latest submission, said where the owner is
          already reading. Without it a status of "Needs Resubmission" is an
          instruction with no content - it moves the question to a phone call.
        */}
        {request.remarks && !request.awaits_office && (
          <div
            className={`mt-6 rounded-xl px-5 py-4 sm:ml-16 ${
              request.status === 'fulfilled' ? 'bg-s-green-tint' : 'bg-s-red-tint'
            }`}
          >
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
              {request.status === 'fulfilled' ? 'Approved with a note' : `${request.status_label} — why`}
            </p>
            <p className="mt-1 whitespace-pre-wrap text-sm font-medium text-ink">{request.remarks}</p>
          </div>
        )}

        {thread.length > 0 && (
          <div className="mt-6 sm:ml-16">
            <h2 className="text-xs font-bold uppercase tracking-wide text-royal">
              {thread.length === 1 ? 'Applicant response' : `Applicant responses (${thread.length})`}
            </h2>
            <ol className="mt-2 flex flex-col gap-3">
              {thread.map((r) => (
                <li key={r.id} className="rounded-xl bg-input px-5 py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span className="text-sm font-bold text-ink">
                      {thread.length > 1 && (
                        <span className="mr-1.5 font-semibold text-ink-muted">
                          Submission #{r.number}
                        </span>
                      )}
                      {r.author.name ?? 'Applicant'}
                    </span>
                    <span className="text-xs italic text-ink-muted">{formatDateTime(r.created_at)}</span>
                  </div>
                  {/*
                    The verdict on THIS submission, not the requirement's current
                    one. The parent carries a single remark that is always the
                    latest, so a history rendered from it told the owner that
                    every earlier attempt was refused for today's reason.
                  */}
                  {r.review_outcome && (
                    <p className="mt-1.5 text-xs font-semibold text-ink-secondary">
                      <span
                        className={r.review_outcome === 'fulfilled' ? 'text-s-green' : 'text-s-red'}
                      >
                        {r.review_status_label}
                      </span>
                      {r.review_remarks && <span className="font-normal"> — {r.review_remarks}</span>}
                    </p>
                  )}
                  {r.body && <p className="mt-1.5 whitespace-pre-wrap text-sm text-ink">{r.body}</p>}
                  {r.document && (
                    <button
                      type="button"
                      onClick={() => documents.download(r.document!.id, r.document!.filename ?? 'attachment')}
                      className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-royal underline hover:text-royal-hover"
                    >
                      <DownloadIcon size={14} />
                      {r.document.filename ?? 'Attachment'}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          </div>
        )}

        {error && <p className="mt-4 text-sm font-medium text-s-red">{error}</p>}

        {/*
          ---- The decision, set apart from the letter ----------------------

          These controls sat in a bare flex row hard against the last
          paragraph, indented to match the prose, so the office's verdict read
          as one more line of the document. A decision is not part of what you
          are reading; it is what you do about it. The rule and the panel say
          so, and the indent is dropped because the panel is not prose.
        */}
        <div className="mt-8 border-t border-line pt-6">
          {canRespond && request.answer_field && (
            <SystemAnswer request={request} field={request.answer_field} onUpdated={onUpdated} />
          )}

          {canRespond && !request.answer_field && !replying && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <PillButton onClick={() => setReplying(true)} className="px-9">
                {thread.length > 0 ? 'Add another response' : 'Respond'}
              </PillButton>
              {thread.length > 0 && (
                <p className="text-sm text-ink-secondary">
                  You can keep adding responses until this office closes the request.
                </p>
              )}
            </div>
          )}

          {canSetStatus && (
            <div className="rounded-xl bg-canvas px-5 py-4">
              {/*
                Named, because a row of coloured buttons under a letter does
                not say whose act it is or what it settles.
              */}
              <p className="text-[11px] font-bold uppercase tracking-wide text-ink-muted">
                Your decision on this requirement
              </p>
              <p className="mt-1 text-sm text-ink-secondary">
                The applicant is told either way, and reads anything you write here word
                for word.
              </p>

              {/*
                ---- One primary, the rest recessive --------------------------

                This was three solid buttons side by side - green, red, orange -
                all the same size and weight, which is three primary actions and
                therefore none. Worse, the solid red sat a few pixels from the
                solid green with nothing between them.

                DESIGN.md: red means STOP. A filled red button among equals is
                an invitation, which is the opposite of a stop. So approving -
                the ordinary outcome, the one an office reaches for most - is
                the filled button, and sending it back is outlined in its own
                colour: unmistakable, reachable, and not the thing your hand
                lands on by default.
              */}
              <div className="mt-4 flex flex-wrap items-center gap-3">
                {officeStatuses
                  .filter((o) => o.value !== request.status)
                  .map((o) => {
                    const positive = o.value === 'fulfilled'
                    const stop = o.value === 'rejected'

                    return (
                      <button
                        key={o.value}
                        type="button"
                        onClick={() => {
                          if (busy) return
                          setReason('')
                          setReasonMissing(false)
                          setNextStatus(o.value)
                        }}
                        /*
                          `aria-disabled`, never `disabled` (AGENTS.md 6.2). A
                          disabled button leaves the tab order and takes its
                          label with it, so a reader who cannot see the row
                          greying out is simply short one control. The press is
                          refused in the handler instead.
                        */
                        aria-disabled={busy || undefined}
                        className={`rounded-lg px-6 py-2.5 text-sm font-semibold shadow-card transition-colors aria-disabled:cursor-wait aria-disabled:opacity-60 ${
                          positive
                            ? 'bg-s-green text-white hover:brightness-110'
                            : stop
                              ? 'border-2 border-s-red bg-white text-s-red hover:bg-s-red-tint'
                              : 'border-2 border-s-orange bg-white text-s-orange hover:bg-s-orange-tint'
                        }`}
                      >
                        Mark {o.label}
                      </button>
                    )
                  })}
              </div>
            </div>
          )}

          {!canRespond && !canSetStatus && (
            <StatusDot status={request.status} label={`Status: ${request.status_label}`} />
          )}
        </div>
      </div>

      {nextStatus && (
        /*
          ---- Every verdict comes through here now ------------------------

          Approving used to bypass this entirely. It is the verdict that ENDS
          the requirement, so it was the one decision on the page that asked
          nothing before acting - and the two that leave the matter open both
          asked. Backwards, and fixed [client, 28 September 2026].

          The tone follows the outcome rather than the dialog: approving is
          green, sending back is red. A red header over "Mark Approved" would
          be the interface disagreeing with itself at the moment a reader is
          deciding whether to trust it.
        */
        <ProtoModal
          title={`Mark ${statusWord} — are you sure?`}
          tone={decisionTone}
          cancelLabel="Go back"
          confirmLabel={busy ? 'Saving…' : `Yes, mark ${statusWord.toLowerCase()}`}
          onCancel={() => {
            setNextStatus('')
            setReason('')
            setReasonMissing(false)
          }}
          onConfirm={() => {
            if (busy) return
            /*
              Refused here rather than by a disabled button, and the reason is
              named on screen when it happens (WCAG 3.3.1/3.3.3). A greyed
              Confirm with no stated cause is the version of this that sends
              people back to the letter looking for what they missed.
            */
            if (!approving && !reason.trim()) {
              setReasonMissing(true)
              return
            }
            setStatus(nextStatus, reason.trim() || undefined)
          }}
          confirmDescribedBy={reasonMissing ? 'requirement-reason-hint' : undefined}
        >
          {/*
            WHAT is being decided, before the form asking about it. A dialog
            that opens with a text box assumes the reader still has the letter
            in mind; they have been looking at a list of eleven of these.
          */}
          <dl className="mb-4 grid gap-x-5 gap-y-2 rounded-xl bg-canvas px-4 py-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
                Requirement
              </dt>
              <dd className="font-bold text-ink">{request.subject}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
                Business
              </dt>
              <dd className="font-bold text-ink">
                {businessName(
                  request.application?.business_name
                    ? { name: request.application.business_name }
                    : null,
                )}
              </dd>
            </div>
          </dl>

          <p className="mb-4 text-sm text-ink-secondary">
            {approving
              ? 'This closes the requirement. The applicant is told it has been accepted, and stops being asked for it.'
              : nextStatus === 'rejected'
                ? 'The requirement stays open, so the applicant can send another document.'
                : 'This puts the requirement back to waiting. Nothing the applicant has already sent is deleted.'}
          </p>

          <label className="block">
            <FieldLabel required={!approving}>
              {approving ? 'Add a note (optional)' : 'Why?'}
            </FieldLabel>
            <textarea
              className={`${inputCls} min-h-24 ${
                reasonMissing ? 'border-s-red ring-1 ring-s-red' : ''
              }`}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value)
                if (reasonMissing) setReasonMissing(false)
              }}
              aria-invalid={reasonMissing || undefined}
              placeholder={
                approving
                  ? 'e.g. Received, thank you — nothing further needed.'
                  : nextStatus === 'rejected'
                    ? 'e.g. Please submit a clearer copy of the certificate.'
                    : 'e.g. Approved in error — still waiting on the certificate.'
              }
            />
            <p
              id="requirement-reason-hint"
              className={`mt-1.5 text-xs ${
                reasonMissing ? 'font-semibold text-s-red' : 'text-ink-secondary'
              }`}
            >
              {reasonMissing
                ? 'Say why first — the applicant is shown this instead of a bare refusal.'
                : 'The applicant reads this word for word.'}
            </p>
          </label>
        </ProtoModal>
      )}

      {confirmingResponse && (
        /*
          ---- The applicant's side of a major decision ---------------------

          Sending a requirement document is the one act on this page an owner
          cannot take back, and it used to happen on a press of "Send" with
          nothing in between. The usual failure is not a change of mind, it is
          the wrong file: the picker keeps no preview, so what the office
          receives is whatever was last chosen, and nobody finds out until the
          office says so days later.

          So the dialog's job is to show the filename back, and it is the only
          thing in it set in bold.
        */
        <ProtoModal
          title="Send this to the office?"
          tone="blue"
          cancelLabel="Keep editing"
          confirmLabel={busy ? 'Sending…' : 'Send response'}
          onCancel={() => setConfirmingResponse(false)}
          onConfirm={() => {
            if (busy) return
            void submitResponse()
          }}
        >
          <p className="mb-4 text-sm text-ink-secondary">
            Going to{' '}
            <span className="font-semibold text-ink">
              {request.from_office?.name ?? request.created_by?.department ?? 'the requesting office'}
            </span>{' '}
            for <span className="font-semibold text-ink">{request.subject}</span>.
          </p>

          <div className="rounded-xl bg-canvas px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
              Attachment
            </p>
            <p className="mt-0.5 text-sm font-bold text-ink">
              {replyFile ? replyFile.name : 'No file attached'}
            </p>
            {replyText.trim() && (
              <>
                <p className="mt-3 text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
                  Your message
                </p>
                <p className="mt-0.5 whitespace-pre-wrap text-sm text-ink">{replyText.trim()}</p>
              </>
            )}
          </div>

          <p className="mt-4 text-xs text-ink-secondary">
            You can send another response later if you need to correct this one.
          </p>
        </ProtoModal>
      )}

      {replying && (
        <div className="mt-6 flex items-start gap-4">
          <AvatarCircle size="sm" />
          <div className="flex-1 rounded-2xl bg-white px-6 py-5 shadow-card">
            <textarea
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder="Write your response…"
              rows={5}
              aria-label="Response"
              className="w-full resize-none border-none bg-transparent text-[15px] text-ink placeholder:text-ink-secondary focus:outline-none"
            />
            {replyFile && (
              <p className="mt-2 flex items-center gap-2 text-xs text-ink-secondary">
                <ShareIcon size={14} /> {replyFile.name}
                <button
                  type="button"
                  onClick={() => setReplyFile(null)}
                  className="font-semibold text-s-red underline"
                >
                  Remove
                </button>
              </p>
            )}
            {attachError && (
              <p role="alert" className="mt-2 text-xs font-medium text-s-red">
                {attachError}
              </p>
            )}
            <div className="mt-3 flex items-center gap-5">
              {/*
                `aria-disabled`, never `disabled` (AGENTS.md 6.2): a disabled
                Send leaves the tab order, and on a form whose whole point is
                this one button that is the control a screen-reader user never
                finds. The press is refused in the handler.
              */}
              <PillButton
                aria-disabled={busy || (!replyText.trim() && !replyFile) || undefined}
                onClick={() => {
                  if (busy || (!replyText.trim() && !replyFile)) return
                  setConfirmingResponse(true)
                }}
                className="px-9 aria-disabled:opacity-60"
              >
                Send
              </PillButton>
              <label
                className="flex cursor-pointer items-center gap-1.5 text-sm text-ink-muted hover:text-ink"
                aria-label="Attach a document"
              >
                <ShareIcon size={22} />
                {busy && converting ? 'Converting…' : 'Attach'}
                <input
                  type="file"
                  accept={ACCEPT_ATTR}
                  className="sr-only"
                  onChange={(e) => {
                    void attachReply(e.target.files?.[0] ?? null)
                    e.target.value = ''
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  setReplying(false)
                  setReplyText('')
                  setReplyFile(null)
                  setAttachError(null)
                }}
                className="ml-auto text-sm font-semibold text-ink-muted underline hover:text-ink"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ── Compose modal (officer) ──────────────────────────────────────────── */
function ComposeModal({
  apps,
  initialAppId = '',
  onClose,
  onCreated,
}: {
  apps: ApplicationListItem[]
  /** Preselected filing, when an officer arrived from its review sheet. */
  initialAppId?: string
  onClose: () => void
  onCreated: (created: OfficerRequest) => void
}) {
  /*
   * Seeded, not locked. The officer arrived from one filing so that is the
   * sensible default, and the picker still works — they may have opened the
   * page meaning to write about a different one, and taking the control away
   * would make them go back and start again.
   */
  const [appId, setAppId] = useState(initialAppId)
  /*
   * No office picker and no type picker.
   *
   * The office is taken from the signed-in account by the API — sending one is
   * ignored — so offering a dropdown here would be a control that looks like it
   * decides something and does not. It used to genuinely decide: a City Health
   * officer could raise a requirement the applicant saw as coming from the Fire
   * Office, which then appeared in the fire office's list and not in City
   * Health's own. The office is shown, not chosen.
   *
   * Type is gone for a simpler reason: an Other Requirement is a document
   * request. There was nothing else it could be.
   */
  const user = useAuth((s) => s.user)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [additionalRemarks, setAdditionalRemarks] = useState('')
  const [reference, setReference] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const converting = useUploadConverting()

  /*
   * The office's reference file is a document the owner opens, so it follows
   * the documentary rule too (18 October 2026): checked, and a HEIC or TIFF
   * converted, when chosen rather than refused by the API on Create.
   */
  async function chooseReference(input: HTMLInputElement) {
    const chosen = input.files?.[0] ?? null
    setError(null)
    setReference(null)
    if (chosen === null) return
    const prepared = await prepareUpload(chosen)
    if (prepared.error !== undefined) {
      setError(prepared.error)
      // Clear the picker too, or it keeps naming a file that will not be sent.
      input.value = ''
      return
    }
    setReference(prepared.file)
  }

  /*
   * The recipient, resolved from the chosen application. Shown, not chosen —
   * see the note at the top of this file for why there is nothing else to
   * choose. `applicant` is nullable because User soft-deletes, and `business`
   * is nullable for the same reason on its own table, so both are guarded.
   */
  const selectedApp = apps.find((a) => String(a.id) === appId) ?? null
  const recipientName = selectedApp
    ? (selectedApp.applicant?.name ?? 'The business owner on file')
    : ''
  const recipientLine = selectedApp
    ? `${recipientName} · applicant for ${businessName(selectedApp.business)}`
    : ''

  async function submit() {
    if (!appId || !subject.trim() || converting) return
    setBusy(true)
    setError(null)
    try {
      const created = await requests.create(Number(appId), {
        subject: subject.trim(),
        ...(body.trim() ? { body: body.trim() } : {}),
        ...(dueDate ? { due_date: dueDate } : {}),
        ...(additionalRemarks.trim() ? { additional_remarks: additionalRemarks.trim() } : {}),
        ...(reference ? { reference } : {}),
      })
      onCreated(created)
    } catch (err) {
      setError(toApiError(err).message)
      setBusy(false)
    }
  }

  return (
    <ProtoModal
      title="Create Other Requirement"
      wide
      cancelLabel="Cancel"
      confirmLabel="Create requirement request"
      onCancel={onClose}
      onConfirm={submit}
      confirmDisabled={busy || converting || !appId || !subject.trim()}
    >
      <p className="mb-5 border-b border-line pb-3 text-sm text-ink-secondary">
        Ask a business owner for a document your office needs.
      </p>
      {error && <p className="mb-4 rounded-lg bg-s-red-tint px-4 py-3 text-sm font-medium text-s-red">{error}</p>}
      <div className="space-y-4">
        <label className="block">
          <FieldLabel required>Requirement / Document name</FieldLabel>
          <input
            className={inputCls}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="e.g. Health Certificate"
          />
        </label>

        <label className="block">
          <FieldLabel required>Business</FieldLabel>
          <select className={inputCls} value={appId} onChange={(e) => setAppId(e.target.value)}>
            <option value="">Select a business…</option>
            {apps.map((a) => (
              <option key={a.id} value={a.id}>
                {/*
                 * Business name AND number. A tracking ID is minted on submit,
                 * so a draft has none and this read "Nena Sari-Sari Store · " —
                 * a separator pointing at nothing. The number is what tells one
                 * owner's two businesses apart, so it is never dropped silently.
                 */}
                {businessName(a.business)} · {a.tracking_id || 'Draft (not yet filed)'}
              </option>
            ))}
          </select>
        </label>

        {/*
         * readOnly, not disabled: a disabled input is skipped by the keyboard
         * and often unread by screen readers, and this is information the
         * officer needs before they send — WCAG 2.1 AA, and the same rule the
         * review sheet follows for its record fields.
         */}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <FieldLabel>To (recipient)</FieldLabel>
            <input
              className={inputCls}
              value={recipientLine}
              readOnly
              placeholder="Choose a business above"
              aria-describedby="request-recipient-note"
            />
            <p id="request-recipient-note" className="mt-1.5 text-xs text-ink-secondary">
              Requirements go to the business owner who filed the application.
            </p>
          </label>
          <label className="block">
            <FieldLabel>From office</FieldLabel>
            <input
              className={inputCls}
              value={user?.department?.name ?? 'Your office'}
              readOnly
              aria-describedby="request-office-note"
            />
            <p id="request-office-note" className="mt-1.5 text-xs text-ink-secondary">
              Set automatically from your account, and recorded as a document request.
            </p>
          </label>
        </div>

        <label className="block">
          <FieldLabel>Description / instructions</FieldLabel>
          <textarea
            className={`${inputCls} min-h-28`}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Describe exactly what the owner needs to submit."
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <FieldLabel>Deadline</FieldLabel>
            <input
              type="date"
              className={inputCls}
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </label>
          <label className="block">
            <FieldLabel>Attachment / reference file</FieldLabel>
            <input
              type="file"
              accept={ACCEPT_ATTR}
              className={inputCls}
              onChange={(e) => void chooseReference(e.currentTarget)}
            />
            <p className="mt-1.5 text-xs text-ink-secondary">
              {converting
                ? 'Converting…'
                : `Optional — a blank form or a sample, for the owner to work from. ${ACCEPTED_FILES_NOTE}.`}
            </p>
          </label>
        </div>

        <label className="block">
          <FieldLabel>Additional remarks</FieldLabel>
          <textarea
            className={`${inputCls} min-h-20`}
            value={additionalRemarks}
            onChange={(e) => setAdditionalRemarks(e.target.value)}
            placeholder="Anything else the owner should know."
          />
        </label>
      </div>
    </ProtoModal>
  )
}

/* ── Page ─────────────────────────────────────────────────────────────── */
export function RequestsPage() {
  const user = useAuth((s) => s.user)
  const isOfficer = Boolean(user?.permissions.includes('request.create'))

  /*
   * Paged, and the total is on the screen.
   *
   * `/requests` has been bounded at 50 rows a page since the lists were capped,
   * and this screen asked for one page and rendered it as though it were the
   * whole feed. BPLO's register holds 124 requests today: 74 of them — every
   * one older than the fiftieth — had no row, no scroll and no control that
   * would reach them, and nothing on the page said so. A reader cannot tell
   * "you have fifty requests" from "we loaded fifty of your requests", which is
   * why the count is stated rather than implied.
   */
  const [page, setPage] = useState(1)
  const [list, setList] = useState<OfficerRequest[]>([])
  /*
   * Both narrowing controls are QUERY PARAMETERS, not a pass over `list`.
   *
   * The same reason the count above is stated rather than implied: this screen
   * holds one page of a longer register. A browser-side filter would search the
   * fifty rows that happen to be downloaded and report "no Rejected
   * requirements" to an office that has eleven of them on page two. Both
   * therefore go to the server and reset the paging, so what is on screen is
   * always the whole answer to what was asked.
   */
  const [status, setStatus] = useState('')
  const [sort, setSort] = useState<'recent' | 'oldest'>('recent')
  const { data, loading, error, reload } = useAsync(
    () => requests.page({ page, sort, ...(status ? { status } : {}) }),
    [page, sort, status],
  )

  // A new question starts at the first page. Without this, changing the filter
  // while reading page three would ask the server for page three of a list that
  // may only have one, and the reader would be shown an empty screen for a
  // filter that does match rows.
  function ask(next: { status?: string; sort?: 'recent' | 'oldest' }) {
    if (next.status !== undefined) setStatus(next.status)
    if (next.sort !== undefined) setSort(next.sort)
    setPage(1)
  }

  // Append rather than replace, so paging in extends the list being read
  // instead of dropping the reader back at the top. De-duplicated by id: a
  // retried page would otherwise render its rows twice under duplicate keys.
  useEffect(() => {
    if (!data) return
    setList((prev) => {
      if (data.meta.current_page === 1) return data.data
      const seen = new Set(prev.map((r) => r.id))
      return [...prev, ...data.data.filter((r) => !seen.has(r.id))]
    })
  }, [data])

  /*
   * The statuses this office may set, and their words, straight from the API.
   * Empty until the first page lands, which is also when the letter view can
   * first be opened, so the control is never drawn from a guess.
   */
  const officeStatuses = data?.meta.office_statuses ?? []
  /*
   * The filter's options, in the API's own words. `statuses` is the longer
   * list — every status a row can hold, including the two no office sets by
   * hand — because a reader narrowing to "For Review" is asking what is on
   * their desk, which is the most useful question this screen answers.
   */
  const statusOptions = [
    { value: '', label: 'All statuses' },
    ...(data?.meta.statuses ?? []),
  ]
  // The chosen status in the API's words, for the count line and the empty
  // state; null while "All statuses" is chosen, which those two read as "say
  // nothing about status" rather than printing the word "All".
  const statusLabel = status
    ? (statusOptions.find((o) => o.value === status)?.label ?? status)
    : null
  const sortWords = sort === 'oldest' ? 'oldest first' : 'newest first'
  const total = data?.meta.total ?? 0
  const hasMore = data ? data.meta.current_page < data.meta.last_page : false
  const firstLoad = loading && list.length === 0

  const [searchParams] = useSearchParams()
  /*
   * Opened on one request by `?request=<id>`, which is where the owner's
   * "Additional requirement requested" and "Requirement accepted/declined"
   * notices point (client, 10 November 2026; they used to open the Application
   * Status page, which does not list requirements). Read again whenever the
   * link changes, so a notice clicked while this page is already open still
   * opens its request. A request not on the loaded page — the newest fifty —
   * simply leaves the list showing, which still has it a page or two down.
   */
  const linkedRequest = Number(searchParams.get('request')) || null
  const [openId, setOpenId] = useState<number | null>(linkedRequest)
  useEffect(() => {
    if (linkedRequest !== null) setOpenId(linkedRequest)
  }, [linkedRequest])
  /*
   * Opened by `?compose=<applicationId>`, which is how the officer's review
   * sheet reaches this page. The sheet does NOT carry its own copy of the
   * composer: two of the same form drift, and this product has already paid
   * for that once with a retyped PSIC picker.
   */
  const composeFor = searchParams.get('compose')
  const [composing, setComposing] = useState(composeFor !== null)

  /*
   * Both seats need this list now, for different reasons: the officer's
   * compose select picks a filing to write to, and the owner's banner below
   * names the filings BPLO has sent back to them.
   *
   * One request either way — it was already being made for the officer, and
   * the owner's copy is scoped to their own filings by the API.
   */
  const { data: apps } = useAsync<ApplicationListItem[]>(() => applications.list(), [])

  /*
   * Filings BPLO has handed back. Only for the owner: an officer opening
   * this page is looking at requirements they raised, and a list of other
   * people's returned filings is not what they came for.
   */
  const returnedFilings = isOfficer ? [] : (apps ?? []).filter((a) => a.status === 'returned')

  const open = list.find((r) => r.id === openId) ?? null

  /*
   * Two cells the phone cards and the table both print, worked out once so
   * the two layouts cannot disagree. Why the side column is a date for an
   * office and an office CODE for an owner is said at the table's cell.
   */
  const rowBusiness = (r: OfficerRequest) =>
    businessName(r.application?.business_name ? { name: r.application.business_name } : null)
  const rowSide = (r: OfficerRequest) => {
    const latest = r.responses?.[r.responses.length - 1]
    return isOfficer
      ? latest
        ? formatDate(latest.created_at)
        : '—'
      : (r.from_office?.code ?? r.created_by?.department ?? '—')
  }

  function patch(updated: OfficerRequest) {
    setList((prev) => prev.map((r) => (r.id === updated.id ? updated : r)))

    /*
     * A row that stops answering the question being asked has to leave, and the
     * total has to leave with it. Approving the last item under a "For Review"
     * filter otherwise returns the office to a list still showing that item,
     * still counting it, and still saying one is waiting for them.
     *
     * Re-asked rather than spliced out locally, because `total` is the server's
     * count and cannot be corrected from here.
     */
    if (status && updated.status !== status) {
      if (page === 1) reload()
      else setPage(1)
    }
  }

  if (open) {
    return (
      <LetterView
        request={open}
        isOfficer={isOfficer}
        officeStatuses={officeStatuses}
        onBack={() => setOpenId(null)}
        onUpdated={patch}
      />
    )
  }

  return (
    <div>
      <PageTitle
        right={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-1">
            {isOfficer && (
              <button
                type="button"
                onClick={() => setComposing(true)}
                className="rounded-full bg-royal px-5 py-2 text-sm font-semibold text-white shadow-card hover:bg-royal-hover"
              >
                Request
              </button>
            )}
            <SortFilter
              sort={{
                value: sort,
                options: [
                  { value: 'recent', label: 'Newest first' },
                  { value: 'oldest', label: 'Oldest first' },
                ],
                onChange: (v) => ask({ sort: v as 'recent' | 'oldest' }),
              }}
              filter={{
                value: status,
                options: statusOptions,
                onChange: (v) => ask({ status: v }),
              }}
            />
          </span>
        }
      >
        Other Requirements
      </PageTitle>

      {/*
        Above the list and OUTSIDE the empty-state branch below: an
        applicant whose only outstanding thing is a returned filing would
        otherwise be shown "No requests yet" on a page that is, at that
        moment, wrong.
      */}
      {returnedFilings.length > 0 && (
        <div className="mb-5 rounded-xl border-l-4 border-s-rose bg-s-rose-tint/40 px-5 py-4">
          <p className="text-sm font-bold text-ink">
            {returnedFilings.length === 1
              ? 'An application was sent back for correction'
              : `${returnedFilings.length} applications were sent back for correction`}
          </p>
          <p className="mt-0.5 text-sm text-ink-secondary">
            This holds up the permit until you answer, so deal with it before the
            requirements below.
          </p>
          <ul className="mt-2 space-y-1">
            {returnedFilings.map((a) => (
              <li key={a.id}>
                <Link
                  to={`/applications/${a.id}`}
                  className="text-sm font-semibold text-royal underline underline-offset-2 hover:no-underline"
                >
                  {a.business?.name ?? a.tracking_id ?? `Application #${a.id}`} — fix and
                  resubmit →
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {firstLoad ? (
        <SkeletonList rows={4} />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : list.length === 0 ? (
        /*
         * "Nothing here" and "nothing matching" are different answers, and
         * giving the first for the second is how a reader concludes the
         * register is empty when it is their own filter that is narrow.
         */
        status ? (
          <EmptyState
            icon={DownloadIcon}
            title="Nothing has that status"
            description={`No requirement is ${statusLabel ?? status} right now. Every other status is still there — this is the filter, not the register.`}
            action={<PillButton onClick={() => ask({ status: '' })}>Show all statuses</PillButton>}
          />
        ) : (
          <EmptyState
            icon={DownloadIcon}
            title="No requests yet"
            description={
              isOfficer
                ? 'Requests you send to applicants for missing documents appear here.'
                : 'When an office needs more from you, their requests appear here.'
            }
            action={
              isOfficer ? (
                <PillButton onClick={() => setComposing(true)}>New request</PillButton>
              ) : undefined
            }
          />
        )
      ) : (
        <>
          <p className="mb-3 text-sm text-ink-muted" role="status">
            {/*
              Both numbers are named (§6.4): how many rows are on the screen,
              and how many the question has in total. `total` is the filtered
              total, because the server counted what was asked for — so the
              sentence has to say what was asked, or "12" reads as the whole
              register.
            */}
            Showing {list.length.toLocaleString()} of {total.toLocaleString()}
            {statusLabel ? ` ${statusLabel.toLowerCase()}` : ''}, {sortWords}.
          </p>
          {/*
            ── On a phone, one card per requirement ─────────────────────────

            Below `sm` the table below scrolled sideways inside a 328px card
            and showed about a column and a half of its six — the business and
            part of its number — so the requirement, the office and the
            button were all off to the right. Owners file from phones. The
            same six facts are stacked here instead, with the table's own
            column headers as their labels where the value does not name
            itself, and the table is kept for `sm` and up.
          */}
          <ProtoCard className="overflow-hidden rounded-xl sm:hidden">
            <ul className="divide-y divide-line">
              {list.map((r) => (
                <li key={r.id} className="px-5 py-4">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 break-words font-bold text-ink">{rowBusiness(r)}</p>
                    <StatusChip tone={REQUIREMENT_ROW_TONE[r.status] ?? 'tint-gray'} className="shrink-0">
                      {r.status_label}
                    </StatusChip>
                  </div>
                  <p className="mt-2 break-words text-sm font-semibold text-ink">{r.subject}</p>
                  {r.body && <p className="mt-0.5 line-clamp-2 text-xs text-ink-secondary">{r.body}</p>}
                  <div className="mt-3 flex items-end justify-between gap-3">
                    <dl className="flex min-w-0 flex-wrap gap-x-6 gap-y-1 text-sm">
                      <div>
                        <dt className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                          Business No.
                        </dt>
                        <dd className="tnum text-ink-secondary">{r.application?.tracking_id || 'Draft'}</dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                          {isOfficer ? 'Submitted' : 'Office'}
                        </dt>
                        <dd className="text-ink-secondary">{rowSide(r)}</dd>
                      </div>
                    </dl>
                    <button
                      type="button"
                      onClick={() => setOpenId(r.id)}
                      aria-label={`${isOfficer && r.awaits_office ? 'Review' : 'View'} ${r.subject}`}
                      className="tap-44 shrink-0 rounded-full bg-royal px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-royal-hover"
                    >
                      {isOfficer && r.awaits_office ? 'Review' : 'View'}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </ProtoCard>
          {/*
            A table, because the columns ARE the information.
            
            This was a card list showing sender, subject and status — and never
            the business. One owner with two businesses got two identical rows,
            and an office looking at its queue could not tell which shop a
            "Health Certificate" belonged to without opening it. Business name
            and business number are what keep them apart, so they are columns.
          */}
          <ProtoCard className="hidden overflow-hidden rounded-xl sm:block">
            <div className="overflow-x-auto">
              {/*
                ---- Why the columns are sized, and not left to the browser --

                Every cell but one wrapped. "BIZ-2026-00008" came down in three
                pieces, "City Environment and Natural Resources Office" in four,
                and a row carrying one line of information stood 130px tall - so
                four requirements filled the screen and the table it was drawn
                as stopped being a table you can run your eye down.

                The cause is that an auto-layout table hands its width to
                whichever column has the longest text, which here is the
                requirement's instructions. So the requirement is told to take
                the slack and everything else is told to keep to one line. The
                truncated cells carry a `title`, and the whole table still
                scrolls sideways below its 58rem rather than folding — from
                `sm` up; a phone gets the cards above.
              */}
              <table className="w-full min-w-[58rem] text-left text-sm">
                <thead>
                  <tr className="bg-canvas/50 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    <th className="px-5 py-3">Business</th>
                    <th className="whitespace-nowrap px-5 py-3">Business No.</th>
                    <th className="w-[40%] px-5 py-3">Requirement</th>
                    <th className="px-5 py-3">{isOfficer ? 'Submitted' : 'Office'}</th>
                    <th className="whitespace-nowrap px-5 py-3">Status</th>
                    {/*
                      Right-aligned, because it is the end of the row and the
                      thing you reach for. A left-aligned action column puts a
                      ragged edge of buttons in the middle of the table.
                    */}
                    <th className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => {
                    const rowTone = REQUIREMENT_ROW_TONE[r.status] ?? 'tint-gray'
                    return (
                      <tr
                        key={r.id}
                        /*
                          A hover state on the whole row. The only thing that
                          moved before was the button at the far right, so on a
                          46rem-wide table there was nothing tying the business
                          name under the pointer to the control being aimed at.
                        */
                        /*
                          `align-middle`, now that the cells are one line each.
                          `align-top` was holding the status chip and the button
                          against the ceiling of a row three lines deep.
                        */
                        className="border-t border-line align-middle transition-colors hover:bg-canvas/50"
                      >
                        <td
                          className="max-w-[15rem] truncate px-5 py-3.5 font-bold text-ink"
                          title={r.application?.business_name ?? undefined}
                        >
                          {rowBusiness(r)}
                        </td>
                        <td className="tnum whitespace-nowrap px-5 py-3.5 text-ink-secondary">
                          {r.application?.tracking_id || 'Draft'}
                        </td>
                        {/*
                          `max-w-0` with a percentage width is the table
                          equivalent of a max-width, and without it `truncate`
                          inside a cell does nothing: a table cell sizes itself
                          to its content, so the instructions simply pushed
                          Office, Status and Action off the right-hand edge.
                        */}
                        <td className="max-w-0 px-5 py-3.5">
                          <span className="block truncate font-semibold text-ink" title={r.subject}>
                            {r.subject}
                          </span>
                          {r.body && (
                            <span className="mt-0.5 block truncate text-xs text-ink-secondary">
                              {r.body}
                            </span>
                          )}
                        </td>
                        <td
                          className="whitespace-nowrap px-5 py-3.5 text-ink-secondary"
                          title={
                            isOfficer
                              ? undefined
                              : (r.from_office?.name ?? r.created_by?.department ?? undefined)
                          }
                        >
                          {/*
                            The office is the useful column for an owner — "who
                            is asking me for this" — and for an office reading
                            its own queue it is always itself, so that side gets
                            the submission date instead.

                            ---- The CODE, not the name ----------------------

                            This printed the full name inside `max-w-[10rem]`,
                            so every row read "City Environme…" — ten rows of
                            the same eleven letters, naming nothing. Worse, the
                            10rem it spent doing that came out of the
                            Requirement column beside it, which was then also
                            cut: both of the columns that carry the answer were
                            truncated so that neither could be read.

                            CENRO, BPLO, CHO — the codes are how the offices are
                            named to applicants everywhere else in BizTrack
                            (the admin register's own Office column, the
                            clearance stages, the office picker in Messages),
                            they never truncate, and the full name is on the
                            cell for a pointer and in the requirement when it
                            is opened.
                          */}
                          {rowSide(r)}
                        </td>
                        <td className="whitespace-nowrap px-5 py-3.5">
                          <StatusChip tone={rowTone}>{r.status_label}</StatusChip>
                        </td>
                        <td className="whitespace-nowrap px-5 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={() => setOpenId(r.id)}
                            /*
                              Named for the row it opens. Eleven buttons all
                              reading "View" are eleven identical stops to
                              anyone listening rather than looking
                              (AGENTS.md 6.2).
                            */
                            aria-label={`${isOfficer && r.awaits_office ? 'Review' : 'View'} ${r.subject}`}
                            className="rounded-full bg-royal px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-royal-hover"
                          >
                            {/* An office with something waiting is being asked to
                                review; everyone else is being offered a read. */}
                            {isOfficer && r.awaits_office ? 'Review' : 'View'}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </ProtoCard>
          {hasMore && (
            <button
              type="button"
              onClick={() => {
                if (!loading) setPage((p) => p + 1)
              }}
              // aria-disabled, never disabled (AGENTS.md 6.2).
              aria-disabled={loading || undefined}
              className="mt-5 w-full rounded-xl border border-line bg-white py-3 text-sm font-semibold text-royal transition-colors hover:bg-canvas aria-disabled:cursor-wait aria-disabled:text-ink-muted"
            >
              {loading ? 'Loading…' : 'Load more'}
            </button>
          )}
        </>
      )}

      {composing && (
        <ComposeModal
          initialAppId={composeFor ?? ''}
          apps={apps ?? []}
          onClose={() => setComposing(false)}
          onCreated={(created) => {
            setList((prev) => [created, ...prev])
            setComposing(false)
          }}
        />
      )}
    </div>
  )
}
