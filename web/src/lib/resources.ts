import axios from 'axios'
import { api } from './api'
import { formatBytes } from './format'
import type {
  StaffMessageRow,
  BlacklistedOwner,
  LguReport,
  ReportKey,
  ReportListItem,
  AnalyticsScope,
  ScopedComputed,
  AdminBusiness,
  AdminCaseload,
  AdminRole,
  AdminUser,
  AdminUserPayload,
  CaseloadMove,
  CaseloadMovePayload,
  AnalyticsSummary,
  Application,
  ApplicationListItem,
  AmendableField,
  AmendmentRow,
  ApplicationType,
  Assignment,
  AssignmentPageMeta,
  AuditLog,
  Barangay,
  Business,
  AnalyticsProvenance,
  AnalyticsRefreshResult,
  Computed,
  BusinessStatus,
  BusinessPayload,
  Clearance,
  ClearanceMeta,
  DashboardReport,
  Department,
  DocumentType,
  FeeAssessment,
  FeeProfile,
  Inspection,
  InspectorPoolMeta,
  InspectorSuggestion,
  PoolInspector,
  InspectionResult,
  LegacyImport,
  LegacyImportGuide,
  Message,
  MessageThreadSummary,
  MessageTranscriptMeta,
  Notification,
  OfficeForm,
  OfficeFormRequirement,
  OfficePerformanceReport,
  OfficerRequest,
  PageMeta,
  PageParams,
  Payment,
  PaymentMethod,
  PaymentOptions,
  PaymentProof,
  OrRecord,
  Permit,
  AdminOwner,
  CertificateSignatories,
  OwnerDirectoryRow,
  OwnerProfile,
  OwnerHistoryEntry,
  PermitHistoryEntry,
  PermitRegisterRow,
  PermitStatusOptions,
  PermitType,
  PrefillResult,
  ProcessingTimeReport,
  PsicCode,
  CreateRequirementPayload,
  OfficeStatusOption,
  RequestStatus,
  TimelineEntry,
  User,
  ReleasedCaseload,
} from './types'

/*
 * Typed wrappers over the BizTrack REST surface (docs/api-contract.md).
 * Every list endpoint returns { data }; a few add { meta }. We unwrap `data`
 * here so callers work with plain resources. Errors bubble as axios errors —
 * pages normalize them through toApiError.
 */

async function unwrap<T>(promise: Promise<{ data: { data: T } }>): Promise<T> {
  const res = await promise
  return res.data.data
}

/**
 * Like unwrap, but keeps the provenance meta.
 *
 * The analytics endpoints are the one place `meta` is not optional detail: it
 * says when the figures were computed and whether they came from a stored
 * refresh or were worked out during this request, and every analytics screen is
 * required to show that. Keeping it in the return type is what stops a caller
 * quietly dropping it — see AnalyticsProvenance.
 */
async function unwrapComputed<T>(
  promise: Promise<{ data: { data: T; meta: AnalyticsProvenance } }>,
): Promise<Computed<T>> {
  const res = await promise
  return { data: res.data.data, meta: res.data.meta }
}

/**
 * Like unwrap, but keeps a `meta` that is part of the answer rather than paging.
 *
 * The clearances endpoint is the case this exists for: its `meta` carries the
 * lock, the reason for it, and the running balance. None of that is decoration
 * around a list — it is half of what the screen is for — so dropping it the way
 * `unwrap` does would leave the caller to invent a lock rule of its own.
 */
async function unwrapMeta<T, M>(
  promise: Promise<{ data: { data: T; meta: M } }>,
): Promise<{ data: T; meta: M }> {
  const res = await promise
  return { data: res.data.data, meta: res.data.meta }
}

/**
 * Like unwrap, but keeps the page meta a paginated list carries.
 *
 * The meta is not optional detail on a list that can run to thousands of rows:
 * without it a screen shows the first page and silently implies it is the whole
 * set. Callers are expected to render the total.
 */
async function unwrapPaged<T, M extends PageMeta = PageMeta>(
  promise: Promise<{ data: { data: T[]; meta: M } }>,
): Promise<{ data: T[]; meta: M }> {
  const res = await promise
  return { data: res.data.data, meta: res.data.meta }
}

/**
 * The page size a list wrapper asks for when its caller is a picker, not a page.
 *
 * Every list endpoint is now bounded server-side, default 50 and hard-capped at
 * 200. That is right for a screen with paging controls and wrong for the two
 * places a list is loaded to be *chosen from* — the officer picker on the review
 * screen and the application select on the compose form both filter the whole
 * list in the browser, so a 50-row page would silently drop the officer or the
 * filing you were looking for. Those wrappers ask for the ceiling.
 *
 * This is a stopgap, not the answer: both controls should move to a server-side
 * search. It is here so that bounding the endpoints does not break them in the
 * meantime.
 */
const PICKER_PAGE_SIZE = 200

/**
 * Turn a failed blob request back into the JSON error envelope (item 111).
 *
 * `responseType: 'blob'` applies to the ERROR body too, so when the API refuses
 * a download the 403 envelope arrives as a Blob rather than an object. Every
 * reader of that failure — toApiError() above all — looks for `data.message`,
 * finds undefined on a Blob, and falls back to "Something went wrong on our end.
 * Please try again."
 *
 * That is why "view/download file uploaded not working" was reported as its own
 * defect. It is largely the office-scoping refusal wearing a mask: the server
 * was saying "this application belongs to another office", the browser had that
 * sentence in hand, and threw it away to show a shrug that reads like a crash.
 * A tester cannot tell a permission boundary from a broken button, so it was
 * filed as the latter.
 *
 * Reading the blob costs one await on the failure path only. The response is
 * rebuilt in place so the interceptors and toApiError() see exactly the shape
 * they would have seen from an ordinary JSON request.
 */
async function rethrowBlobError(error: unknown): Promise<never> {
  const res = axios.isAxiosError(error) ? error.response : undefined
  if (res?.data instanceof Blob) {
    try {
      const text = await res.data.text()
      // A non-JSON body (an HTML error page, a truncated stream) is not worth
      // guessing at: leave the blob alone and let the generic message stand.
      res.data = JSON.parse(text)
    } catch {
      /* keep the original response */
    }
  }
  throw error
}

/**
 * Authenticated file download: fetch the endpoint as a blob (Bearer header is
 * injected by the api interceptor), then trigger a browser save as `filename`.
 * Used for permit PDFs, receipts, and the analytics CSV export.
 */
async function downloadBlob(url: string, filename: string): Promise<void> {
  const res = await api.get(url, { responseType: 'blob' }).catch(rethrowBlobError)
  const objectUrl = URL.createObjectURL(res.data as Blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(objectUrl)
}

/**
 * Authenticated inline view: fetch the endpoint as a blob, then point a tab at
 * the object URL so PDFs and images render instead of downloading. Pass a tab
 * opened synchronously from the click handler so popup blockers stay quiet.
 */
async function viewBlob(url: string, target?: Window | null): Promise<void> {
  showBlob(await fetchBlob(url), target)
}

/** An authenticated file as a Blob, for a screen that draws it itself. */
async function fetchBlob(url: string): Promise<Blob> {
  const res = await api.get(url, { responseType: 'blob' }).catch(rethrowBlobError)
  return res.data as Blob
}

/**
 * A file already in hand, opened in a tab as `viewBlob` opens one. For a
 * screen that has fetched it once and must not fetch it again: every fetch of
 * a file is a `file.downloaded` row on the audit trail (App\Support\DownloadLog).
 */
export function showBlob(blob: Blob, target?: Window | null): void {
  const objectUrl = URL.createObjectURL(blob)
  if (target && !target.closed) target.location.replace(objectUrl)
  else window.open(objectUrl, '_blank', 'noopener')
  // The tab needs the URL to survive the handoff; reclaim it a minute later.
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
}

/* ── Reference ────────────────────────────────────────────────────────── */

export const reference = {
  barangays: () => unwrap<Barangay[]>(api.get('/reference/barangays')),
  /** Names only, and public: the owner's home address on sign-up and Edit Profile. */
  barangayNames: () => unwrap<Pick<Barangay, 'id' | 'name'>[]>(api.get('/barangays')),
  psicCodes: () => unwrap<PsicCode[]>(api.get('/reference/psic-codes')),
  departments: () => unwrap<Department[]>(api.get('/reference/departments')),
  documentTypes: () => unwrap<DocumentType[]>(api.get('/reference/document-types')),
  /**
   * The amendment form's field list — definitions only, no business.
   *
   * Fetched with the rest of the reference data so the step can draw its four
   * boxes before any per-filing request returns. The values that go IN them
   * come from `applications.amendments`.
   */
  amendableFields: () => unwrap<AmendableField[]>(api.get('/reference/amendable-fields')),
  permitTypes: () => unwrap<PermitType[]>(api.get('/reference/permit-types')),
}

/* ── Businesses ───────────────────────────────────────────────────────── */

export const businesses = {
  /**
   * The caller's own businesses, newest first.
   *
   * Asks for the picker ceiling, not the default page. Item 110 made this list
   * the ONLY way to say which business a renewal is against — the dialog owns
   * that decision now, and there is no second control further down the wizard
   * to fall back on. A 50-row page would mean an owner with fifty-one
   * businesses simply could not renew the fifty-first: it would not be missing
   * from a list they could scroll, it would not be offered at all.
   *
   * Callers that want the page meta still have `page()` below.
   */
  list: (params: PageParams = {}) =>
    unwrap<Business[]>(
      api.get('/businesses', {
        params: { per_page: PICKER_PAGE_SIZE, ...params },
      }),
    ),
  /** Same list, keeping the page meta. */
  page: (params: PageParams = {}) => unwrapPaged<Business>(api.get('/businesses', { params })),
  get: (id: number) => unwrap<Business>(api.get(`/businesses/${id}`)),
  create: (body: BusinessPayload) => unwrap<Business>(api.post('/businesses', body)),
  update: (id: number, body: BusinessPayload) =>
    unwrap<Business>(api.put(`/businesses/${id}`, body)),
  /** Renewal/amendment prefill: prior permit + suggested permit types (v2). */
  prefill: (id: number, type: 'renewal' | 'amendment') =>
    unwrap<PrefillResult>(api.get(`/businesses/${id}/prefill`, { params: { type } })),
}

/* ── Applications ─────────────────────────────────────────────────────── */

export interface ApplicationFilters extends PageParams {
  status?: string
  type?: string
  q?: string
}

/**
 * The paper form's "Amendment from:" checkboxes, on the wire (items 82/84).
 *
 * All optional: drafts autosave half-answered, and the server derives
 * `has_amendments` from these rather than trusting a client to send it.
 * "Others (specify)" has no boolean of its own — the text is the tick, exactly
 * as on the paper, where you cannot tick Others without naming the other.
 */
export interface AmendmentAnswers {
  amendment_ownership?: boolean
  amendment_location?: boolean
  amendment_nature?: boolean
  amendment_other?: string | null
  /**
   * Section A3 — From/To. The API constrains these to the four structures the
   * paper form prints and writes both back to null whenever A1 is No, so a
   * caller cannot leave a stale conversion on a renewal that changes nothing.
   */
  amendment_from_registration_type?: string | null
  amendment_to_registration_type?: string | null
}

/**
 * Which permits a renewal or amendment is for — and, when it is for none of
 * them, whether that was said or merely never asked.
 *
 * `prior_permit_id` is the PRIMARY: the renewal chain is keyed on it and the
 * BPLO form prints it in its header. `prior_permit_ids` is every permit the
 * filing covers, primary included, because a shop renews the Mayor's Permit,
 * the Sanitary Permit and the FSIC in one visit rather than one at a time.
 */
export interface PriorPermitChoice {
  prior_permit_id: number | null
  prior_permit: Permit | null
  prior_permit_ids: number[]
}

/** One filing the applicant has started, saved before it could be a draft. */
export interface WizardDraftSummary {
  /*
   * Addressed by id, so an applicant may have several of one kind. The key
   * was (user, application_type) until 29 September 2026, and three starts
   * of a New Business Permit left one row: each save replaced the last.
   */
  id: number
  application_type: string
  title: string | null
  updated_at: string | null
  /** When it was last resumed. Moves on open, never on save. */
  last_opened_at?: string | null
}

export interface WizardDraftRecord extends WizardDraftSummary {
  payload: Record<string, unknown>
}

/**
 * Answers saved before the API will accept a business.
 *
 * ── Why this exists beside `applications` ───────────────────────────────────
 *
 * A draft is an `applications` row and needs a `businesses` row, and the API
 * will not create one without a name, a form of organization, a registration
 * number, a barangay and a line of business — answers spread across the
 * wizard's second and third steps. Until then the applicant's typing had
 * nowhere to go but the tab it was typed in.
 *
 * These endpoints hold it. One row per user per form, replaced on save and
 * deleted the moment a real draft exists. Nothing but the wizard reads the
 * payload, and nothing validates it: they are answers in progress, most of
 * them incomplete by definition. The register's own rules are untouched — a
 * saved row here can never become a filing.
 */
export const wizardDrafts = {
  /** Every unfinished filing this applicant has, newest first. */
  list: () => unwrap<WizardDraftSummary[]>(api.get('/wizard-drafts')),
  /**
   * One unfinished filing with its answers, or null if it has gone.
   *
   * Null rather than a throw on 404: the row may have been deleted from
   * the Drafts page in another tab, and the honest response to resuming
   * something that no longer exists is a blank form, not an error screen.
   */
  get: async (id: number): Promise<WizardDraftRecord | null> => {
    try {
      return await unwrap<WizardDraftRecord>(api.get(`/wizard-drafts/${id}`))
    } catch {
      return null
    }
  },
  /** Begin one. Called on the first change, never on merely opening a form. */
  create: (body: {
    application_type: string
    payload: Record<string, unknown>
    title?: string | null
    /** Names this opening of the wizard; a repeat writes to the row the first began. */
    visit?: string
  }) => unwrap<WizardDraftSummary>(api.post('/wizard-drafts', body)),
  save: (id: number, body: { payload: Record<string, unknown>; title?: string | null }) =>
    unwrap<WizardDraftSummary>(api.put(`/wizard-drafts/${id}`, body)),
  /**
   * Change the name and nothing else.
   *
   * No payload: `update` treats it as optional, so the answers are left
   * alone. The drafts list does not load them and must not send them back.
   */
  rename: (id: number, title: string | null) =>
    unwrap<WizardDraftSummary>(api.put(`/wizard-drafts/${id}`, { title })),
  /**
   * The applicant throws it away. Idempotent — deleting nothing is a success.
   * Kept in the audit log's Removed view, like a deleted application draft.
   */
  discard: (id: number) => api.delete(`/wizard-drafts/${id}`),
  /**
   * The wizard's own clean-up once a real draft exists. Nothing is lost —
   * the answers live on in that draft — so the audit log records it as
   * superseded rather than removed. Idempotent, like `discard`.
   */
  supersede: (id: number) => api.delete(`/wizard-drafts/${id}`, { params: { superseded: 1 } }),
}
export const applications = {
  /**
   * Filings visible to the caller, newest first.
   *
   * Paged server-side — this returned 1,668 rows and 832 KB to the super admin.
   * `list()` still resolves to a plain array so existing callers keep working;
   * it asks for the 200-row ceiling because its remaining callers filter in the
   * browser. Screens that show a list should use `page()` and render the total.
   */
  list: (filters: ApplicationFilters = {}) =>
    unwrap<ApplicationListItem[]>(
      api.get('/applications', {
        params: { per_page: PICKER_PAGE_SIZE, ...filters },
      }),
    ),
  /** Same list, keeping the page meta. Prefer this on any screen with a list. */
  page: (filters: ApplicationFilters = {}) =>
    unwrapPaged<ApplicationListItem>(api.get('/applications', { params: filters })),
  get: (id: number) => unwrap<Application>(api.get(`/applications/${id}`)),
  create: (
    body: {
      business_id: number
      application_type: ApplicationType
      /** Applicant's own name for the filing (blank keeps the business name). */
      title?: string
      permit_type_ids: number[]
      /** Set on renewal/amendment to link the prior permit (v2). */
      prior_permit_id?: number
      /**
       * Every permit this renewal covers. Sent alongside `prior_permit_id`, not
       * instead of it — the primary keys the renewal chain and this is the full
       * set the applicant ticked.
       */
      prior_permit_ids?: number[]
      /** Revenue-code fee inputs (drives the itemized Tax Order of Payment). */
      fee_profile?: FeeProfile
      /** Business tax in full by Jan 20, or in four quarters (Ord. Sec. 2N). */
      payment_mode?: 'annual'
      /** RA 10173 consent for this filing, so a reopened draft keeps the tick. */
      data_privacy_consent?: boolean
    } & AmendmentAnswers,
  ) => unwrap<Application>(api.post('/applications', body)),
  update: (
    id: number,
    body: {
      business_id?: number
      title?: string
      permit_type_ids?: number[]
      fee_profile?: FeeProfile | null
      payment_mode?: 'annual'
      data_privacy_consent?: boolean
    } & Partial<AmendmentAnswers>,
  ) => unwrap<Application>(api.put(`/applications/${id}`, body)),
  submit: (id: number) => unwrap<Application>(api.post(`/applications/${id}/submit`)),
  resubmit: (id: number) => unwrap<Application>(api.post(`/applications/${id}/resubmit`)),
  /**
   * Answer the fields BPLO ticked, and resubmit in the same act.
   *
   * Keyed by `form:` code rather than by column name: the code is what the
   * officer ticked and what the API validates against, and sending a column
   * name would be a request body choosing where to write.
   *
   * There is no separate resubmit call afterwards — correcting IS
   * resubmitting, in one transaction, so a correction cannot be saved and
   * then left sitting unsent.
   */
  corrections: (id: number, fields: Record<string, string>) =>
    unwrap<Application>(api.post(`/applications/${id}/corrections`, { fields })),
  cancel: (id: number) => unwrap<Application>(api.post(`/applications/${id}/cancel`)),
  /**
   * An OFFICER corrects the filing's own answers, from Edit mode.
   *
   * The whole business goes up, not a patch: the endpoint runs the
   * applicant's own validator, which asks for the required fields together.
   * Every changed column is audited server-side with the officer named.
   */
  updateFields: (id: number, body: Record<string, unknown>) =>
    unwrap<unknown>(api.put(`/applications/${id}/fields`, body)),
  /**
   * Throw a DRAFT away. Refused (422) on anything already submitted, where
   * `cancel` above is the right verb — see ApplicationController::destroy for
   * why the two are different acts rather than two names for one.
   *
   * Soft on the server, so the row survives for recovery; from the browser's
   * point of view it is gone, and the caller reloads rather than patching it
   * out of a local list.
   */
  destroy: (id: number) => unwrap<{ id: number }>(api.delete(`/applications/${id}`)),
  /**
   * The amendable business details, with what the register holds and what this
   * amendment asks for.
   *
   * Returns EVERY amendable detail, not only the ones asked about, because the
   * screen is "what it is now, what you want it to be" — a form showing only
   * the new values asks somebody to remember what they are replacing.
   */
  amendments: (id: number) =>
    unwrap<AmendmentRow[]>(api.get(`/applications/${id}/amendments`)),
  /**
   * State new values. Refused as a WHOLE if any field is not amendable, so a
   * request naming four good details and one bad one writes nothing — applying
   * four fifths would leave the applicant to work out which fifth went missing.
   */
  setAmendments: (id: number, changes: { field: string; new_value: string | null }[]) =>
    unwrap<AmendmentRow[]>(api.post(`/applications/${id}/amendments`, { changes })),
  /** Withdraw one requested change. */
  removeAmendment: (id: number, field: string) =>
    unwrap<AmendmentRow[]>(api.delete(`/applications/${id}/amendments/${field}`)),
  timeline: (id: number) => unwrap<TimelineEntry[]>(api.get(`/applications/${id}/timeline`)),
  /**
   * Which permit a renewal/amendment is for. Separate from update() because a
   * business holds several permits with different expiry dates, so the choice
   * outlives the moment the draft was created and has to be re-readable.
   */
  priorPermit: (id: number) =>
    unwrap<PriorPermitChoice>(api.get(`/applications/${id}/prior-permit`)),
  /**
   * A renewal names the permit it carries forward, and there is no longer any
   * other answer.
   *
   * `declaredNone` used to ride along here — the applicant ticking "my permit
   * was issued on paper", which told a skipped question from an answered one
   * when both arrived as `prior_permit_id: null`. The client retired the paper
   * case on 18 September 2026, so a null is once again just an unanswered
   * question and the flag has nothing left to distinguish.
   */
  setPriorPermit: (id: number, priorPermitId: number | null, priorPermitIds: number[] = []) =>
    unwrap<PriorPermitChoice>(
      api.put(`/applications/${id}/prior-permit`, {
        prior_permit_id: priorPermitId,
        prior_permit_ids: priorPermitIds,
      }),
    ),
  reject: (id: number, reason: string) =>
    unwrap<Application>(api.post(`/applications/${id}/reject`, { reason })),
}

/* ── LGU Clearances (the stage that opens once the first payment clears) ── */

/**
 * The six supporting clearances for one application.
 *
 * Contract: docs/clearances-after-payment.md, "API contract for the rebuild".
 *
 * Every mutation here resolves to the WHOLE list-plus-meta rather than the row
 * it touched, even though the API also returns the row on its own. That is
 * deliberate and it is about money, for two separate reasons that both bite.
 *
 *   The FEES INTERACT. Each card quotes what applying will add, computed
 *   through `FeeCalculator::assess`, and the Fire Code fee is 10% of the
 *   mayor's permit plus regulatory fees (RA 9514) — so applying for one
 *   clearance moves ANOTHER clearance's `fee_preview`. Patching the single
 *   returned row into local state would leave the other five quoting prices
 *   the assessment no longer agrees with, and a wrong price on a button that
 *   spends the applicant's money is the worst kind of stale.
 *
 *   The BALANCE lives in `meta`, not in any row. Applying accrues, so every
 *   mutation changes `total_assessed` and `balance_due` — and the balance is
 *   the thing holding the permit. A response that updated a card but not the
 *   ledger above it would show a fee charged and a balance that had not moved.
 *
 * `apply` is the one to be careful with. The doc describes it as "re-assesses,
 * returns the clearance row + new balance": it is a WRITE that re-prices the
 * filing, not a selection, which is why the screen confirms before pressing it
 * over a held copy and why nothing here retries it.
 */
export const clearances = {
  /**
   * The six rows plus `meta` — the gate (`unlocked`, `locked_reason`) and the
   * ledger (`total_assessed`, `total_paid`, `balance_due`).
   */
  list: (applicationId: number) =>
    unwrapMeta<Clearance[], ClearanceMeta>(api.get(`/applications/${applicationId}/clearances`)),
  /** Ask this office to issue the clearance. Its fee joins the balance due. */
  apply: async (applicationId: number, code: string) => {
    await api.post(`/applications/${applicationId}/clearances/${code}/apply`)
    return clearances.list(applicationId)
  },
  /** Withdraw the request. Its own labelled control, never a second Apply. */
  unapply: async (applicationId: number, code: string) => {
    await api.delete(`/applications/${applicationId}/clearances/${code}/apply`)
    return clearances.list(applicationId)
  },
}

/* ── Per-office application forms (UI prototype Parts 4-7) ─────────────── */

export const officeForms = {
  /** All saved per-office form payloads for an application. */
  list: (applicationId: number) =>
    unwrap<OfficeForm[]>(api.get(`/applications/${applicationId}/office-forms`)),
  /**
   * Upsert one office form's opaque JSON.
   *
   * `submit` is what separates saving from handing in. Saving a sheet stores
   * the answers and nothing else; a sheet is submitted to its office — the
   * permit moves to For Approval and the office is routed — only when the
   * caller says every required answer is there.
   *
   * The caller decides because the caller is the only one who can:
   * `officeFormMissing` is the rule, it lives in the browser beside the sheet
   * it describes, and there is no PHP copy of it to re-check against. That is a
   * weak guarantee on purpose — an applicant who forces `submit` on a
   * half-filled sheet gets it returned by the office, which is the same outcome
   * as filling it in badly, and is a far smaller cost than a form that cannot
   * be saved at all.
   */
  save: (
    applicationId: number,
    permitTypeCode: string,
    formData: Record<string, unknown>,
    submit = false,
  ) =>
    unwrap<OfficeForm>(
      api.put(`/applications/${applicationId}/office-forms/${permitTypeCode}`, {
        form_data: formData,
        submit,
      }),
    ),
  /**
   * Put one file into one slot of the zoning sheet's checklist.
   *
   * A `FormData` post rather than the JSON every other call here makes, for the
   * same reason `documents.upload` does: the file has to leave the browser as a
   * multipart part. The response carries the whole checklist back rather than
   * the one row, so the panel never has to merge server state into its own.
   */
  uploadRequirement: (
    applicationId: number,
    permitTypeCode: string,
    documentCode: string,
    file: File,
  ) => {
    const body = new FormData()
    body.append('file', file)

    return unwrap<{
      permit_type_code: string
      requirements: OfficeFormRequirement[]
    }>(
      api.post(
        `/applications/${applicationId}/office-forms/${permitTypeCode}/requirements/${documentCode}`,
        body,
        { headers: { 'Content-Type': 'multipart/form-data' } },
      ),
    )
  },
  /**
   * Section X of the CPDD paper, blank, for the applicant to take to a notary.
   *
   * A bearer-fetched blob rather than a plain link, like every other PDF here:
   * the endpoint is authenticated, so an <a href> would download the login
   * page's 401 envelope instead of the form.
   */
  declaration: (applicationId: number, permitTypeCode: string, filename: string) =>
    downloadBlob(
      `/applications/${applicationId}/office-forms/${permitTypeCode}/declaration`,
      filename,
    ),
  /**
   * Take one checklist file back off, deleting the stored copy with it.
   *
   * `documentId` says which. Omitted, the endpoint clears the whole slot —
   * what Remove meant while a slot held one file, and what an un-updated
   * tab still asks for.
   */
  removeRequirement: (
    applicationId: number,
    permitTypeCode: string,
    documentCode: string,
    documentId?: number,
  ) =>
    unwrap<{ permit_type_code: string; requirements: OfficeFormRequirement[] }>(
      api.delete(
        `/applications/${applicationId}/office-forms/${permitTypeCode}/requirements/${documentCode}`,
        documentId === undefined ? undefined : { data: { document_id: documentId } },
      ),
    ),
}

/* ── Documents ────────────────────────────────────────────────────────── */

export const documents = {
  /**
   * Attach a file to a draft. Pass `permitTypeId` instead of a document type
   * for a clearance the applicant already holds and is submitting rather than
   * applying for (checklist item 59); the API names the attachment after that
   * permit so the reviewing office can read the list without decoding it.
   */
  upload: (
    applicationId: number,
    documentTypeId: number | null,
    file: File,
    permitTypeId?: number,
  ) => {
    const form = new FormData()
    if (documentTypeId !== null) form.append('document_type_id', String(documentTypeId))
    if (permitTypeId !== undefined) form.append('permit_type_id', String(permitTypeId))
    form.append('file', file)
    // Response may carry ocr_suggestions for PDFs (v2 OCR-lite).
    return unwrap<import('./types').UploadedDocument>(
      api.post(`/applications/${applicationId}/documents`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }),
    )
  },
  /** Take an attachment back off a draft; deletes the stored file too. */
  remove: (applicationId: number, documentId: number) =>
    unwrap<{ id: number }>(api.delete(`/applications/${applicationId}/documents/${documentId}`)),
  downloadUrl: (id: number) => `${api.defaults.baseURL}/documents/${id}/download`,
  /** Authenticated save-to-disk (the plain downloadUrl has no bearer header). */
  download: (id: number, filename: string) => downloadBlob(`/documents/${id}/download`, filename),
  /** Authenticated open-in-a-tab: PDFs and images render, nothing is saved. */
  view: (id: number, target?: Window | null) => viewBlob(`/documents/${id}/download`, target),
}

/* ── Machine-learning features (ML subject, December 2026) ───────────── */

export const ml = {
  /**
   * The Smart Business Classification Assistant: up to three PSIC codes for
   * a description in the applicant's own words. Suggestions only — the
   * picker still makes the applicant choose.
   */
  psicSuggestions: (q: string) =>
    unwrap<import('./types').PsicSuggestion[]>(api.get('/psic-suggestions', { params: { q } })),
  /** Keep a file Automated Document Verification flagged; the office sees that it was kept. */
  keepDocument: (documentId: number) =>
    unwrap<import('./types').AppDocument>(api.post(`/documents/${documentId}/keep`)),
}

/* ── Messaging (per-application thread; v2) ───────────────────────────── */

export interface ThreadFilters extends PageParams {
  /**
   * The inbox's Filter, answered in SQL.
   *
   * Server-side because the inbox is paged at fifty: narrowing the downloaded
   * page would tell a clerk with ninety conversations that nothing is unread
   * while the unread ones sit on page two.
   *
   *  unread   — somebody else wrote and this reader has not opened it
   *  awaiting — the reader's own turn was the last one
   *  quiet    — nothing has been said on the filing at all
   */
  narrow?: 'unread' | 'awaiting' | 'quiet'
}

export const messages = {
  /** Inbox for the Messages page: one row per conversation, newest first. Paged. */
  threads: (params: ThreadFilters = {}) =>
    unwrap<MessageThreadSummary[]>(api.get('/message-threads', { params })),
  /** Same inbox, keeping the page meta. */
  threadsPage: (params: ThreadFilters = {}) =>
    unwrapPaged<MessageThreadSummary>(api.get('/message-threads', { params })),
  /**
   * One conversation, oldest message first, with its meta.
   *
   * `departmentId` picks the office the conversation is with. Omitting it asks
   * for the whole filing — every conversation the reader may open, merged in
   * time order — which for an officer is their own office's and nothing else.
   *
   * The meta is not optional detail: it carries `offices`, the only list of
   * offices this applicant may open a conversation with, so there is no
   * bare-array variant of this call. One that dropped the meta would leave the
   * caller unable to say who the transcript is with.
   *
   * Bounded to the most recent `meta.window` turns rather than page one of an
   * ascending list, so the transcript always ends on the latest message.
   */
  listWithMeta: async (
    applicationId: number,
    departmentId?: number | null,
  ): Promise<{ data: Message[]; meta: MessageTranscriptMeta }> => {
    const res = await api.get<{ data: Message[]; meta: MessageTranscriptMeta }>(
      `/applications/${applicationId}/messages`,
      { params: departmentId ? { department_id: departmentId } : {} },
    )
    return { data: res.data.data, meta: res.data.meta }
  },
  /**
   * Send a message; optional attachment is posted as multipart.
   *
   * `departmentId` is the addressee. Leaving it off is not a shortcut for "any
   * office" — the API addresses it to the sender's own office, or to BPLO for
   * an applicant, and refuses outright anything that is not on the filing.
   */
  send: (
    applicationId: number,
    body: string,
    attachment?: File | null,
    departmentId?: number | null,
  ) => {
    if (attachment) {
      const form = new FormData()
      form.append('body', body)
      form.append('attachment', attachment)
      if (departmentId) form.append('department_id', String(departmentId))
      return unwrap<Message>(
        api.post(`/applications/${applicationId}/messages`, form, {
          headers: { 'Content-Type': 'multipart/form-data' },
        }),
      )
    }
    return unwrap<Message>(
      api.post(`/applications/${applicationId}/messages`, {
        body,
        ...(departmentId ? { department_id: departmentId } : {}),
      }),
    )
  },
  /*
   * The enquiry that has no filing behind it — always BPLO.
   *
   * No id in the path means "mine", which is what an applicant sends: someone
   * who has registered no business has no tracking id to put in a URL. An
   * officer passes the person's id; the office check is on the server, so the
   * two-argument form is not a way in for anybody else.
   */
  generalWithMeta: async (
    userId?: number | null,
    departmentId?: number | null,
  ): Promise<{ data: Message[]; meta: MessageTranscriptMeta }> => {
    const res = await api.get<{ data: Message[]; meta: MessageTranscriptMeta }>(
      userId ? `/general-messages/${userId}` : '/general-messages',
      // Omitted, not sent as null: the server reads a missing office as BPLO,
      // which is what every caller written before offices had front doors
      // relies on.
      departmentId ? { params: { department_id: departmentId } } : undefined,
    )
    return { data: res.data.data, meta: res.data.meta }
  },
  sendGeneral: (
    body: string,
    attachment?: File | null,
    userId?: number | null,
    departmentId?: number | null,
  ) => {
    const url = userId ? `/general-messages/${userId}` : '/general-messages'
    if (attachment) {
      const form = new FormData()
      form.append('body', body)
      form.append('attachment', attachment)
      // A multipart body carries the office as a field like everything else;
      // the server reads either place.
      if (departmentId) form.append('department_id', String(departmentId))
      return unwrap<Message>(
        api.post(url, form, {
          headers: { 'Content-Type': 'multipart/form-data' },
        }),
      )
    }
    return unwrap<Message>(
      api.post(url, departmentId ? { body, department_id: departmentId } : { body }),
    )
  },
  /*
   * ── The office's line to the System Administrator ─────────────────
   *
   * Same two-shape addressing as a general enquiry: no id means "mine", which
   * is what an officer sends; the super admin names the officer whose
   * conversation they are opening. Who may open which is decided on the
   * server, so the two-argument form is not a way in for anybody else.
   */
  adminWithMeta: async (
    userId?: number | null,
  ): Promise<{ data: Message[]; meta: MessageTranscriptMeta }> => {
    const res = await api.get<{ data: Message[]; meta: MessageTranscriptMeta }>(
      userId ? `/admin-messages/${userId}` : '/admin-messages',
    )
    return { data: res.data.data, meta: res.data.meta }
  },
  sendAdmin: (body: string, attachment?: File | null, userId?: number | null) => {
    const url = userId ? `/admin-messages/${userId}` : '/admin-messages'
    if (attachment) {
      const form = new FormData()
      form.append('body', body)
      form.append('attachment', attachment)
      return unwrap<Message>(
        api.post(url, form, { headers: { 'Content-Type': 'multipart/form-data' } }),
      )
    }
    return unwrap<Message>(api.post(url, { body }))
  },
  /** Every office account, for the System Administrator's inbox. */
  staffThreads: (params: { q?: string; narrow?: 'unread' } = {}) =>
    unwrap<StaffMessageRow[]>(api.get('/admin/staff-messages', { params })),
  /** Attachment save-to-disk (the resource's download_url carries no bearer). */
  attachmentDownload: (id: number, filename: string) =>
    downloadBlob(`/message-attachments/${id}/download`, filename),
  /** Attachment open-in-a-tab, same bearer-fetch trick as documents.view. */
  attachmentView: (id: number, target?: Window | null) =>
    viewBlob(`/message-attachments/${id}/download`, target),
}

/* ── Officer requests / Other Requirements (v2) ───────────────────────── */

export interface RequestFilters extends PageParams {
  status?: string
  /**
   * Server-side, because the list is paged: sorting the downloaded page would
   * order fifty rows and leave the fifty-first out of the order it belongs in.
   */
  sort?: 'recent' | 'oldest'
}

export const requests = {
  /** Requests visible to the caller, newest first. Paged (default 50). */
  list: (filters: RequestFilters = {}) =>
    unwrap<OfficerRequest[]>(api.get('/requests', { params: filters })),
  /**
   * Same list, keeping the page meta — which also carries `office_statuses`,
   * the statuses an office may set and the words to show for them.
   */
  page: (filters: RequestFilters = {}) =>
    unwrapPaged<
      OfficerRequest,
      PageMeta & {
        /** What an office may set a status TO. Shorter than `statuses`. */
        office_statuses: OfficeStatusOption[]
        /** Every status a row can hold — what the filter offers. */
        statuses: OfficeStatusOption[]
      }
    >(api.get('/requests', { params: filters })),
  /**
   * An office raises a requirement against an application.
   *
   * No `department_id` and no `request_type`. The office is taken from the
   * signed-in account server-side — sending one is ignored — and an Other
   * Requirement is a document request by definition, so neither is the
   * officer's to choose. Multipart whenever a reference file is attached,
   * because a blank form or template travels with the request.
   */
  create: (applicationId: number, body: CreateRequirementPayload) => {
    const { reference, ...fields } = body
    const url = `/applications/${applicationId}/requests`
    if (!reference) return unwrap<OfficerRequest>(api.post(url, fields))

    const form = new FormData()
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null && value !== '') form.append(key, String(value))
    }
    form.append('reference', reference)
    return unwrap<OfficerRequest>(
      api.post(url, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }),
    )
  },
  /** The office's reference file (a blank form, a template), opened in a tab. */
  viewReference: (id: number, target?: Window | null) =>
    viewBlob(`/requests/${id}/reference`, target),
  /** Owner responds; optional document is posted as multipart. */
  respond: (id: number, body: string, document?: File | null, documentTypeId?: number) => {
    if (document) {
      const form = new FormData()
      form.append('body', body)
      form.append('document', document)
      if (documentTypeId != null) form.append('document_type_id', String(documentTypeId))
      return unwrap<OfficerRequest>(
        api.post(`/requests/${id}/respond`, form, {
          headers: { 'Content-Type': 'multipart/form-data' },
        }),
      )
    }
    return unwrap<OfficerRequest>(api.post(`/requests/${id}/respond`, { body }))
  },
  /** Owner fills in a system requirement's own field: the TIN (stored at once). */
  answerTin: (id: number, tin: string) =>
    unwrap<OfficerRequest>(api.post(`/requests/${id}/answer`, { tin })),
  /** Owner uploads the one DENR permit a requirement asks for. */
  answerDocument: (id: number, document: File) => {
    const form = new FormData()
    form.append('document', document)
    return unwrap<OfficerRequest>(
      api.post(`/requests/${id}/answer`, form, { headers: { 'Content-Type': 'multipart/form-data' } }),
    )
  },
  /** Officer closes a submitted request. */
  /**
   * The office rules on a submission.
   *
   * `needs_resubmission` sends it back with a reason and keeps the requirement
   * alive — the client's "do not mark it completed after rejection". `rejected`
   * remains in the API for withdrawing a requirement raised in error, which is
   * a different act and is not offered on the review screen.
   *
   * `remarks` is required by the API for anything but an approval.
   */
  close: (id: number, outcome: RequestStatus, remarks?: string) =>
    unwrap<OfficerRequest>(
      api.post(`/requests/${id}/close`, {
        outcome,
        ...(remarks ? { remarks } : {}),
      }),
    ),
}

/* ── Payments ─────────────────────────────────────────────────────────── */

export const payments = {
  fee: (applicationId: number) =>
    unwrap<FeeAssessment>(api.get(`/applications/${applicationId}/fee`)),
  /**
   * An ESTIMATE of what this filing would be billed, from a profile still being
   * typed. Writes nothing.
   *
   * `fee()` above cannot serve this: it persists a FeeAssessment, so polling it
   * while somebody types would raise a Tax Order of Payment on a draft nobody
   * has submitted. POST carries the profile so the figure tracks the screen
   * rather than lagging behind the autosave.
   */
  feePreview: (applicationId: number, feeProfile: FeeProfile) =>
    unwrap<FeeAssessment>(
      api.post(`/applications/${applicationId}/fee-preview`, {
        fee_profile: feeProfile,
      }),
    ),
  /**
   * Pay. In simulated mode the payment comes back `completed`; with online
   * payment on it comes back `pending` with a `pay_url` to send the owner to or
   * show as a QR code, and completes later (see `get` / `check`).
   */
  pay: (applicationId: number, method: PaymentMethod) =>
    unwrap<Payment>(api.post(`/applications/${applicationId}/pay`, { method })),
  /**
   * BPLO marks this filing paid over the counter at City Hall. The amount is
   * the balance due, same as `pay` above. Since the thesis panel's revisions
   * the officer sends the OR number and the date paid (both required) and may
   * attach a photo of the receipt, and only the officer holding the filing at
   * BPLO may — anyone else is refused with a plain sentence.
   */
  markPaidAtCounter: (
    applicationId: number,
    body: { or_number: string; or_date: string; photo?: File | null },
  ) => {
    const form = new FormData()
    form.append('or_number', body.or_number)
    form.append('or_date', body.or_date)
    if (body.photo) form.append('photo', body.photo)
    return unwrap<Payment>(
      api.post(`/applications/${applicationId}/counter-payment`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }),
    )
  },
  /**
   * The mode, the methods it offers and any online payment already in flight.
   * The pay screen lists what this returns rather than its own list, because
   * the methods depend on a switch the super admin can flip at any time.
   */
  options: (applicationId: number) =>
    unwrap<PaymentOptions>(api.get(`/applications/${applicationId}/payment-options`)),
  /** One payment as the server holds it now. What the waiting screen polls. */
  get: (id: number) => unwrap<Payment>(api.get(`/payments/${id}`)),
  /** Ask the payment service once, now, whether this payment has gone through. */
  check: (id: number) => unwrap<Payment>(api.post(`/payments/${id}/check`)),
  /**
   * "Pay a different way". The server asks the payment service once first, so
   * the answer can be `completed` (it was paid after all), `failed`, or
   * `pending` with `set_aside` — in the last two a new payment can be started.
   */
  abandon: (id: number) => unwrap<Payment>(api.post(`/payments/${id}/abandon`)),
  history: (params: PageParams = {}) => unwrap<Payment[]>(api.get('/payments', { params })),
  /** Same history, keeping the page meta. */
  historyPage: (params: PageParams = {}) => unwrapPaged<Payment>(api.get('/payments', { params })),
  /** Download the simulated payment receipt PDF (Bearer blob; v2). */
  receipt: (id: number, filename: string) => downloadBlob(`/payments/${id}/receipt`, filename),
  /**
   * The same receipt, opened rather than saved.
   *
   * The endpoint is behind a Bearer token, so no `<a href>` can reach it and
   * downloading was the only thing the screen could offer. That is the wrong
   * default for the commonest reason to come here — checking what a charge was
   * — which should not cost a file in the Downloads folder. Pass a tab opened
   * synchronously inside the click handler; see `viewBlob`.
   */
  viewReceipt: (id: number, target?: Window | null) => viewBlob(`/payments/${id}/receipt`, target),
}

/* ── Proof of a counter payment (thesis panel, matrix item 4) ────────────── */

export const paymentProofs = {
  /** The proof waiting on BPLO for this filing, or null. The owner, BPLO and the super admin. */
  pending: (applicationId: number) =>
    unwrap<PaymentProof | null>(api.get(`/applications/${applicationId}/payment-proof`)),
  /**
   * The owner sends proof after paying at the counter: the OR number with the
   * date paid, a photo of the receipt, or both. Marks nothing paid. Refused
   * while one is still pending (client, 10 November 2026); after BPLO
   * rejects it, a new one is taken.
   */
  send: (applicationId: number, body: { or_number?: string; or_date?: string; photo?: File | null }) => {
    const form = new FormData()
    if (body.or_number) form.append('or_number', body.or_number)
    if (body.or_date) form.append('or_date', body.or_date)
    if (body.photo) form.append('photo', body.photo)
    return unwrap<PaymentProof>(
      api.post(`/applications/${applicationId}/payment-proofs`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }),
    )
  },
  /**
   * The owner's newest proof on this bill, waiting or rejected with BPLO's
   * reason, or null. The Pay page reads this; Mark as paid reads `pending`.
   */
  latest: (applicationId: number) =>
    unwrap<PaymentProof | null>(api.get(`/applications/${applicationId}/payment-proof/latest`)),
  /** BPLO's officer holding the filing rejects the waiting proof, with a reason. */
  reject: (id: number, reason: string) =>
    unwrap<PaymentProof>(api.post(`/payment-proofs/${id}/reject`, { reason })),
  /** The photo of the receipt, opened in a tab (pass one opened inside the click). */
  view: (id: number, target?: Window | null) => viewBlob(`/payment-proofs/${id}/file`, target),
  /** The same photo as a Blob, for Audit Logs to draw inline; open it with `showBlob`. */
  file: (id: number) => fetchBlob(`/payment-proofs/${id}/file`),
}

/* ── OR Records (thesis panel, matrix item 5) ─────────────────────────────── */

export const orRecords = {
  /** Payments carrying an OR, newest date paid first. BPLO and the super admin. */
  page: (params: PageParams & { q?: string } = {}) =>
    unwrapPaged<OrRecord>(api.get('/or-records', { params })),
}

/* ── Officer queues + review ──────────────────────────────────────────── */

export interface AssignmentWithApplication extends Assignment {
  application: Assignment['application'] & {
    documents?: Application['documents']
  }
}

export interface AssignmentFilters extends PageParams {
  /**
   * Who holds the case (client §10): nobody, me, or a colleague.
   *
   * Server-side, like every other narrowing on this list, because the queue is
   * paged — splitting fifty downloaded rows in the browser would tell an
   * officer whose cases are on page two that they hold nothing.
   *
   * Absent means "all", which is the tab the client asks for first. An unknown
   * value is a 422 rather than a silently-ignored parameter: a queue that
   * answers "Unassigned" with everybody's caseload invites an officer to take
   * work that is already somebody's.
   */
  oic?: 'unassigned' | 'mine' | 'others'
  /**
   * The assignment's own state: pending | in_progress | completed | returned.
   * Comma-separated, like `application_status` below.
   *
   * This is THIS OFFICE'S state, not the filing's, and the two are routinely
   * different: a filing stays `under_review` until every office has signed off,
   * so an office that has already approved is still looking at an application
   * in review. The For Approval tab passes the not-yet-done states here so it
   * stops asking an office to approve what it has already approved.
   */
  status?: string
  /**
   * The *application's* status, which is what most of the queue tabs split on.
   * Comma-separated, e.g. 'for_approval,returned,approved'.
   * Filter here rather than in the browser — see AssignmentPageMeta.
   */
  application_status?: string
  /**
   * 0 = open filings only, 1 = finished ones, absent = both.
   *
   * Added with the removal of `awaiting_other_permits` on 4 October 2026.
   * A filing reaches `approved` at payment and stays there while its other
   * permits come in, so `application_status` alone stopped telling a live
   * filing from one the city has finished with. `decided_at` is what does,
   * and this is how to ask for it.
   */
  application_decided?: 0 | 1
  /**
   * The state of THIS OFFICE'S own permit on the filing — the second machine.
   * Comma-separated, e.g. 'for_inspection'.
   *
   * Needed because neither status above can answer "what is waiting on me" once
   * a permit reaches its site visit: `approveClearance()` completes the
   * assignment when the paperwork is accepted, and the filing stays
   * `approved` and undecided throughout. The server matches this against the
   * permit whose issuing office IS the assignment's department, so an office is
   * never selected on a clearance beside its own.
   */
  clearance_status?: string
  /**
   * New / renewal / amendment, on the filing behind the assignment.
   *
   * `application_type` and not `type`, matching `application_status` above: on
   * this endpoint the bare noun reads as the ASSIGNMENT's type, and
   * application-vs-assignment is already the confusion this list is written to
   * avoid. `/applications` takes the same narrowing under the name `type`,
   * which is right there because there is only one noun in play.
   */
  application_type?: string
}

export const assignments = {
  /**
   * The officer queue, newest assignment first.
   *
   * Paged server-side — this returned 4,620 rows and 2.2 MB to the super admin
   * and 1,293 to a single office. `list()` still resolves to a plain array so
   * existing callers keep working, but a screen that splits this list by
   * application status MUST pass `application_status` and read the tab totals
   * from `page().meta.application_status_counts`; filtering a page in the
   * browser silently shows one page's worth and calls it the queue.
   */
  list: (filters: AssignmentFilters = {}) =>
    unwrap<Assignment[]>(api.get('/assignments', { params: filters })),
  /** Same queue, keeping the page meta and the whole-set status counts. */
  page: (filters: AssignmentFilters = {}) =>
    unwrapPaged<Assignment, AssignmentPageMeta>(api.get('/assignments', { params: filters })),
  get: (id: number) =>
    unwrap<Assignment & { application: Application }>(api.get(`/assignments/${id}`)),
  /**
   * `permitTypeIds`: BPLO's ticks on a NEW filing at For Approval — which of
   * the five clearances this business needs (client, 5 October 2026: "BPLO
   * decides, no rules"). Omitted everywhere else; the API refuses it there.
   */
  approve: (id: number, remarks?: string, permitTypeIds?: number[]) =>
    unwrap<Assignment>(
      api.post(`/assignments/${id}/approve`, {
        remarks,
        ...(permitTypeIds ? { permit_type_ids: permitTypeIds } : {}),
      }),
    ),
  /**
   * Refuse this office's permit outright. Not a correction — a refusal.
   *
   * The difference from `return` below is what it costs: since
   * 24 September 2026 the business permit is released at payment, and a
   * refused clearance SUSPENDS it until the applicant re-applies and the
   * office approves. `return` costs nothing and repeats as often as needed.
   *
   * No `target`. A pointer says which answer to fix, and this is not a
   * request to fix an answer — the reason is prose because what it has to
   * carry is why the permit cannot be granted at all.
   */
  reject: (
    id: number,
    reason: string,
    remedy: string,
    /*
     * Which rows the refusal is about, optional — the same pointer Return
     * carries. A refusal can be about the business rather than about one
     * answer, so naming nothing is a real answer and not an omission.
     */
    target: string | null = null,
    notes: Record<string, string> = {},
  ) =>
    unwrap<Assignment>(
      api.post(`/assignments/${id}/reject`, {
        reason,
        remedy,
        ...(target ? { remarks_target: target } : {}),
        ...(Object.keys(notes).length > 0 ? { remarks_notes: notes } : {}),
      }),
    ),
  /**
   * Send one permit back for the applicant to fix.
   *
   * `target` is the optional POINTER — which checklist row or which answer on
   * the sheet the remarks are about, as a stable code. The prose is never
   * parsed to derive it; see the migration that added `remarks_target`.
   */
  return: (
    id: number,
    remarks: string,
    target?: string | null,
    /**
     * One remark per returned field, keyed by the same `form:` code as
     * `target`. Empty for a plain prose return, which is every return that
     * names no fields.
     */
    notes: Record<string, string> = {},
  ) =>
    unwrap<Assignment>(
      api.post(`/assignments/${id}/return`, {
        remarks,
        // Omitted rather than sent as null when there is none: the endpoint
        // takes it `sometimes`, and an absent key is the same answer with less
        // to read in the request log.
        ...(target ? { remarks_target: target } : {}),
        ...(Object.keys(notes).length > 0 ? { remarks_notes: notes } : {}),
      }),
    ),
  /**
   * Change what an ALREADY RETURNED filing is being asked for.
   *
   * Same body as `return` above, different act. The filing is on the
   * applicant's desk: this corrects the instruction in place and moves
   * nothing, so the applicant is not bounced out of a repair already under
   * way and the history does not claim a second return happened. The
   * endpoint refuses anything that is not currently returned.
   */
  /* Refusing names its rows too, since 30 September 2026 — see `return`. */
  amendReturn: (
    id: number,
    remarks: string,
    target: string | null = null,
    notes: Record<string, string> = {},
  ) =>
    unwrap<Assignment>(
      api.post(`/assignments/${id}/amend-return`, {
        remarks,
        ...(target ? { remarks_target: target } : {}),
        ...(Object.keys(notes).length > 0 ? { remarks_notes: notes } : {}),
      }),
    ),
  /**
   * Take this case: become its Officer in Charge (client §2).
   *
   * 409 when a colleague got there first — a conflict rather than a permission
   * problem, because the officer was entitled to try and the answer is about
   * timing. The screen prints who holds it and stops offering the button.
   */
  claim: (id: number) => unwrap<Assignment>(api.post(`/assignments/${id}/claim`)),
  /**
   * Put it back in the office pool — stop being its Officer in Charge.
   *
   * Never "hand it to X": choosing somebody else's workload is `oic.assign`,
   * the super admin's. This returns the case to Unassigned, where any officer
   * of the office can take it.
   */
  release: (id: number) => unwrap<Assignment>(api.post(`/assignments/${id}/release`)),
  /** Assign a specific officer to this assignment (permission oic.assign; v2). */
  /**
   * Set who holds this assignment. `null` is the office QUEUE — nobody.
   *
   * The endpoint took a required officer until 27 September 2026, so the
   * Officer in Charge screen could only name a successor and an office losing
   * its last officer had nowhere to release work from. `null` here is the same
   * meaning `reassign-caseload` has always given `to_user_id: null`.
   *
   * The field is sent either way, never omitted: the server validates it
   * `present`, because a request that simply forgot it would otherwise release
   * a filing in silence.
   */
  assign: (id: number, officer_user_id: number | null, reason?: string) =>
    unwrap<Assignment>(api.post(`/assignments/${id}/assign`, { officer_user_id, reason })),
  /**
   * Set which RA 11032 tier this filing belongs to (simple / complex /
   * highly_technical). Answers with the whole APPLICATION, not the assignment.
   *
   * That return type is the interesting part and it is deliberate: changing the
   * tier changes `deadline_at`, recomputed from the original submission date
   * because the statute's clock runs from filing rather than from
   * reclassification. The caller therefore needs the filing back, not this
   * office's row on it, or the screen would show a new category over the old
   * deadline. `tier` must be one of the values the payload offered in
   * `application.ra11032.tiers` — the API refuses anything else, because the
   * three tiers and their day counts are statute.
   */
  classify: (id: number, tier: string) =>
    unwrap<Application>(api.post(`/assignments/${id}/classification`, { tier })),
}

/* ── Inspections ──────────────────────────────────────────────────────── */

export const inspections = {
  /**
   * Paged. The unpaged version returned every inspection on record — 2,850 rows
   * and 1.8 MB once the register held three years of history — and the page took
   * the browser down trying to render them. Newest first.
   */
  list: (filters: { status?: string; page?: number; per_page?: number } = {}) =>
    unwrapPaged<Inspection>(api.get('/inspections', { params: filters })),
  get: (id: number) => unwrap<Inspection>(api.get(`/inspections/${id}`)),
  /**
   * Type, change or clear (null) the inspector's name on a visit.
   *
   * For the record only (client, 5 October 2026): an inspector may have no
   * account, and the officer in charge still decides the visit. It replaced
   * `claim` / `release`, which made the inspector an account.
   */
  nameInspector: (id: number, inspectorName: string | null) =>
    unwrap<Inspection>(api.patch(`/inspections/${id}/inspector`, { inspector_name: inspectorName })),
  /** Names this office has typed before, newest first, at most 20. */
  inspectorNames: () => unwrap<string[]>(api.get('/inspections/inspector-names')),
  /**
   * Book the FIRST visit on one permit. Answers with the inspection it creates.
   *
   * Addressed by the permit's CODE and not by an inspection id, unlike every
   * other call in this object, because there is no inspection yet — this is what
   * opens one. That is also why it hangs off the application: the pivot row
   * `application_permit_types` is the thing being moved, and it is keyed on the
   * pair.
   *
   * Booking is a separate act from approving the paperwork, deliberately. The
   * service used to schedule a visit two working days out the instant an office
   * approved (`scheduleInspectionFor`); the client's verified procedure is
   * "Select Inspection Date and Approve Inspection", so the office says when. A
   * permit sits at `for_inspection` with no visit until somebody calls this, and
   * before this method existed there was no screen that could.
   *
   * Only the office that ISSUES the permit may call it —
   * `InspectionController::schedule` compares the caller's department against
   * `permit_types.issuing_department_id` and answers 403 otherwise — so a caller
   * must not draw the control on another office's clearance.
   *
   * `scheduled_at` is a full ISO instant, not a date: the applicant's Awaiting
   * Other Permits card prints it with `formatDateTime`, so a bare day would show
   * a visit booked for midnight.
   */
  /**
   * `inspector_name` is optional: the name can also be added on the card
   * later. `inspector_id` names one from the office's pool instead (27
   * October 2026); the server writes that inspector's name beside it.
   */
  schedule: (
    applicationId: number,
    code: string,
    scheduled_at: string,
    inspector_name: string | null = null,
    inspector_id: number | null = null,
  ) =>
    unwrap<Inspection>(
      api.post(`/applications/${applicationId}/permits/${code}/inspection`, {
        scheduled_at,
        inspector_name,
        inspector_id,
      }),
    ),
  /**
   * Who should take the visit on that day, from the office's pool, with the
   * reasons — and the next free day when nobody is (27 October 2026).
   */
  suggest: (applicationId: number, code: string, date: string, except: number | null = null) =>
    unwrap<InspectorSuggestion>(
      api.get(`/applications/${applicationId}/permits/${code}/inspection-suggestion`, {
        params: { date, except: except ?? undefined },
      }),
    ),
  /** The same, for a re-inspection or a move of an existing visit; `moving` leaves its own slot out. */
  suggestFor: (id: number, date: string, moving = false) =>
    unwrap<InspectorSuggestion>(
      api.get(`/inspections/${id}/suggestion`, { params: { date, moving: moving ? 1 : undefined } }),
    ),
  conduct: (
    id: number,
    body: { result: InspectionResult; findings?: string; signatories?: { role: string; name: string }[] },
  ) => unwrap<Inspection>(api.post(`/inspections/${id}/conduct`, body)),
  /** The names the OBO confirms before a pass releases the Certificate of Occupancy. */
  certificateNames: (id: number) =>
    unwrap<{
      required: boolean
      certificate?: string
      rows: { role: string; name: string | null }[]
      not_needed: string[]
    }>(api.get(`/inspections/${id}/certificate-names`)),
  reschedule: (id: number, scheduled_at: string, inspector_id?: number | null) =>
    unwrap<Inspection>(
      api.post(`/inspections/${id}/reschedule`, {
        scheduled_at,
        ...(inspector_id === undefined ? {} : { inspector_id }),
      }),
    ),
  /**
   * Book a fresh visit after a failed one. Answers with the NEW inspection.
   *
   * Not `reschedule`. That one moves a visit that has not happened yet and
   * overwrites `scheduled_at` on the row; this one leaves the failed visit
   * exactly where it is and adds a second row, so the record keeps saying the
   * premises failed once and passed later. The returned id is a different
   * inspection, and the caller has to go to it to record the result.
   */
  reinspect: (id: number, scheduled_at: string, inspector_id: number | null = null) =>
    unwrap<Inspection>(api.post(`/inspections/${id}/reinspect`, { scheduled_at, inspector_id })),
}

/* ── An office's pool of inspectors (27 October 2026) ─────────────────────── */

export type InspectorInput = {
  name: string
  mobile_number?: string | null
  is_active?: boolean
  works_days?: number[]
  max_visits_per_day?: number
  notes?: string | null
  barangay_ids?: number[]
  user_id?: number | null
}

export const inspectors = {
  /** The office's own pool; the super admin names an office with `department_id`. */
  list: (departmentId?: number) =>
    api
      .get<{ data: PoolInspector[]; meta: InspectorPoolMeta }>('/inspectors', {
        params: { department_id: departmentId },
      })
      .then((r) => r.data),
  /** The office's staff with accounts, to link an inspector to one. */
  accounts: () => unwrap<{ id: number; name: string }[]>(api.get('/inspectors/accounts')),
  create: (body: InspectorInput) => unwrap<PoolInspector>(api.post('/inspectors', body)),
  update: (id: number, body: Partial<InspectorInput>) => unwrap<PoolInspector>(api.put(`/inspectors/${id}`, body)),
  remove: (id: number) => unwrap<{ id: number }>(api.delete(`/inspectors/${id}`)),
  addLeave: (id: number, body: { starts_on: string; ends_on: string; reason?: string | null }) =>
    unwrap<PoolInspector>(api.post(`/inspectors/${id}/leaves`, body)),
  removeLeave: (id: number, leaveId: number) =>
    unwrap<PoolInspector>(api.delete(`/inspectors/${id}/leaves/${leaveId}`)),
  /** A proposal: the barangays divided among the active inspectors, neighbours together. */
  suggestAreas: () =>
    unwrap<{ id: number; name: string; barangay_ids: number[]; barangays: string[] }[]>(
      api.post('/inspectors/suggest-areas'),
    ),
  applyAreas: (areas: { id: number; barangay_ids: number[] }[]) =>
    api
      .post<{ data: PoolInspector[]; meta: InspectorPoolMeta }>('/inspectors/apply-areas', { areas })
      .then((r) => r.data),
}

/* ── Permits ──────────────────────────────────────────────────────────── */

/**
 * What `GET /permits` narrows on, beyond the page.
 *
 * Both are matched by the server INSIDE the reader's own scope, so neither can
 * widen what a session may see — see PermitController::index. `q` matches the
 * permit number, the business name and the filing's tracking ID; nothing else,
 * which is what the search field's label has to say out loud.
 *
 * `status` is a single permit status (`active`, `expired`, `superseded`,
 * `revoked`, `suspended`), not the comma-separated list /applications takes.
 * The server validates it against the PermitStatus enum, so an unknown value is
 * a 422 rather than a filter that silently matches nothing.
 */
export interface PermitFilters extends PageParams {
  q?: string
  status?: string
  /**
   * Add each permit's `requirements_count` (the owner's My Permits). `1`, not
   * `true`: a query string carries "true" as text, which Laravel's boolean
   * rule refuses with a 422.
   */
  with_requirements?: 1
  /**
   * One office, named by the permit type it issues (`CEC`, `FSIC`, …).
   *
   * An office is named by its CERTIFICATE rather than by a department id
   * because that is what a permit carries: `permits.permit_type_id`, never a
   * department. The server validates the code against the register, so an
   * office the City removes — MARKET, gone on 6 September 2026 — is a 422
   * rather than a filter that silently matches nothing.
   */
  permit_type?: string
  /**
   * Every office BUT this one — "other permits in a separate view" (checklist
   * item 18). The Permits page sends BUSINESS here for its Other offices view.
   */
  exclude_permit_type?: string
  /**
   * Businesses removed from the register (checklist item 21). `hide` drops
   * their certificates, `only` lists nothing else, `include` both. Absent
   * means no filtering; the register page sends `hide` by default.
   */
  retired?: 'hide' | 'include' | 'only'
  /**
   * The column to order by, from the server's own whitelist.
   *
   * Sorting used to run in the browser over the 25 rows in hand, because
   * `/permits` accepted no ordering and an unknown key would have been dropped
   * in silence — a control that looks like it works. The endpoint takes one
   * now, so the sort reaches the whole register.
   */
  sort?: PermitSort
  dir?: 'asc' | 'desc'
  /**
   * Certificates lapsing inside this many days, counted from today.
   *
   * A window in DAYS rather than a date, because that is how the question is
   * asked at a counter — "this month", "the next 90 days" — and a stored date
   * would mean something different every midnight. The server also excludes
   * anything already expired or superseded: a certificate that lapsed last
   * month has expired, and one that was replaced early is not the one in
   * force, so neither is work waiting on a renewal.
   */
  expiring_within?: number
  /**
   * Suspended at least this many days — BPLO's chase list (client,
   * 5 October 2026: "after 30 days unresolved BPLO sees it in a list").
   */
  suspended_over_days?: number
  /**
   * Business Permits expired more than this many days with no renewal issued,
   * no later permit and no renewal filed — BPLO's "not renewed" list [Ken,
   * 5 October 2026].
   */
  not_renewed_over_days?: number
  /** Issued on or after this date (inclusive). */
  issued_from?: string
  /** Issued on or before this date — the whole of that day, inclusive. */
  issued_to?: string
  /**
   * Ask for the register row rather than the contracted payload.
   *
   * Off everywhere but the administrator's table. It adds the BAN, the
   * certificate face, the signer, the permit this one replaced and the office
   * sheet the applicant filled in — four more eager loads that the owner's
   * Profile and the filing detail screen have no use for.
   */
  detail?: boolean
}

/**
 * The columns `GET /permits` will order by.
 *
 * Must match `PermitController::SORTS` exactly. A key that is not in that
 * array is a 422, which is the point: the server resolves the key through its
 * own whitelist and nothing from the query string reaches SQL.
 */
export type PermitSort =
  | 'ban'
  | 'permit_number'
  | 'business'
  | 'permit_type'
  | 'tracking_id'
  | 'status'
  | 'valid_from'
  | 'valid_until'
  | 'issued_at'

export const permits = {
  /**
   * Permits the caller may see, newest issuance first.
   *
   * Paged, and office-scoped: this used to return all 4,122 permits to every
   * office reviewer, not just BPLO. An owner's own list is unaffected.
   */
  list: (params: PageParams = {}) => unwrap<Permit[]>(api.get('/permits', { params })),
  /** Same list, keeping the page meta. */
  page: (params: PermitFilters = {}) => unwrapPaged<Permit>(api.get('/permits', { params })),
  /**
   * The register row — every detail the administrator's table prints.
   *
   * A separate call rather than a flag on `page` so the TYPE says which
   * payload came back. `PermitRegisterRow` carries the BAN, the face and the
   * office sheet; `Permit` does not, and a single method returning either
   * would make every one of those an optional the table has to guard.
   */
  register: (params: Omit<PermitFilters, 'detail'> = {}) =>
    unwrapPaged<PermitRegisterRow>(api.get('/permits', { params: { ...params, detail: 1 } })),
  get: (id: number) => unwrap<Permit>(api.get(`/permits/${id}`)),
  /**
   * The clearances this applicant submitted a COPY of, across every filing.
   *
   * Unpaged on purpose, unlike `list` above: this is bounded at six clearances
   * per filing and only ever holds the caller's own uploads, so there is no
   * 4,122-row case to defend against. Self-scoped server-side — an officer
   * calling it gets their own uploads, which is nothing.
   *
   * The rows are NOT permits. See `HeldClearance` for why they carry no number,
   * no validity and no verify link, and why rendering them like the issued list
   * would be a claim the City never made.
   */
  verify: (permitNumber: string) =>
    unwrap<import('./types').VerifyResult>(api.get(`/verify/${permitNumber}`)),
  /** Download the rendered permit certificate PDF (Bearer blob; v2). */
  pdf: (id: number, filename: string) => downloadBlob(`/permits/${id}/pdf`, filename),
  /**
   * Open the same certificate in a tab instead of saving it.
   *
   * ── Wanted twice, from opposite ends of the building ──────────────────
   *
   * Issue #103 asks the admin permit table for a "view a permit" action, and
   * this is what it means: the certificate the City actually issued, not a
   * second detail screen restating the row. `/permits/{id}/pdf` already
   * renders the full face — owner, address, line of business, signature
   * block, QR — and a screen rebuilt from PermitResource would carry none of
   * it while looking authoritative. The officer review sheet wanted the same
   * thing for the certificate it had just issued, and for a while pointed a
   * View link at a route that does not exist.
   *
   * Why it has to go through here at all: `/permits/{id}/pdf` is a Bearer
   * endpoint, so a plain link or a `window.open` on the URL gets a 401. That
   * is the reason the certificate could only be DOWNLOADED until now.
   * `viewBlob` is the mechanism documents, message attachments and payment
   * receipts already use — same endpoint as `pdf` above, same authorisation
   * (PermitController::authorizeView), different disposition: the blob is
   * pointed at rather than downloaded. Checking one permit should not leave a
   * PDF in Downloads; PaymentsPage reached that conclusion first for receipts.
   *
   * `target` is a tab the caller opened synchronously inside the click
   * handler; see `viewBlob` for why the popup blocker requires that.
   */
  viewPdf: (id: number, target?: Window | null) => viewBlob(`/permits/${id}/pdf`, target),
  /**
   * Lift a suspension on a business permit. BPLO and the super admin only.
   *
   * The suspension itself is automatic — a clearance office refusing a permit
   * suspends the business permit in the same transaction — so this is the
   * human overruling it, and the reason is required because it is the whole
   * record of why a sanctioned permit is trading again.
   *
   * It does NOT clear the refusal. The permit that was refused stays refused;
   * what is being decided is that the business may trade on its business
   * permit while that clearance is unsettled.
   */
  liftSuspension: (id: number, reason: string) =>
    unwrap<Permit>(api.post(`/permits/${id}/lift-suspension`, { reason })),
  /**
   * Revoke a permit. BPLO and the super admin only (`permit.revoke`), reason
   * required. The server sets the status, the revocation date and reason,
   * writes the audit entry and tells the owner; it refuses a certificate that
   * is already expired, superseded or revoked. Answers with the register row.
   */
  revoke: (id: number, reason: string) =>
    unwrap<PermitRegisterRow>(api.post(`/permits/${id}/revoke`, { reason })),
  /** What the Change status dialog may offer, and what (if anything) locks it. */
  statusOptions: (id: number) => unwrap<PermitStatusOptions>(api.get(`/permits/${id}/status-options`)),
  /** Change status — the issuing office only; the server says no to anyone else. */
  changeStatus: (id: number, status: string, reason: string) =>
    unwrap<PermitRegisterRow>(api.post(`/permits/${id}/status`, { status, reason })),
  /**
   * The requirements submitted for a permit — the same list the Permits
   * table's Requirements Submitted column shows its office.
   */
  requirements: (id: number) =>
    unwrap<
      { id: number; name: string; filename: string; status: string | null; download_url: string; from_request?: boolean }[]
    >(api.get(`/permits/${id}/requirements`)),
  /** Every status the permit has held, newest first. */
  history: (id: number) => unwrap<PermitHistoryEntry[]>(api.get(`/permits/${id}/history`)),
}

/* ── Notifications ────────────────────────────────────────────────────── */

export const notifications = {
  /**
   * The notification centre, newest first. Paged (default 50).
   *
   * `unread` is the count across every notification, not the page — the badge
   * would otherwise under-report as soon as the unread ones fall past page one.
   */
  // `meta` is optional in the return type on purpose: callers build this shape
  // by hand for optimistic read/read-all updates, and requiring the page meta
  // there would make a local state update a paging concern.
  list: async (
    params: PageParams = {},
  ): Promise<{ data: Notification[]; unread: number; meta?: PageMeta }> => {
    const res = await api.get<{
      data: Notification[]
      meta: PageMeta & { unread: number }
    }>('/notifications', { params })
    return {
      data: res.data.data,
      unread: res.data.meta?.unread ?? 0,
      meta: res.data.meta,
    }
  },
  read: (id: number) => api.post(`/notifications/${id}/read`),
  readAll: () => api.post('/notifications/read-all'),
}

/* ── Analytics ────────────────────────────────────────────────────────── */

export const analytics = {
  summary: () => unwrap<AnalyticsSummary>(api.get('/analytics/summary')),
  /** Download the summary as a CSV report (Bearer blob; v2). */
  export: (filename = 'biztrack-analytics.csv') => downloadBlob('/analytics/export', filename),

  /*
   * The precomputed screens. Each resolves to { data, meta }: the
   * statistics plus when they were computed, and whether that was a stored
   * refresh or this very request. Read the meta onto the screen — these are
   * batch figures, as fresh as the last `analytics:refresh` and no fresher,
   * which is a thing a reader has to be told rather than left to infer.
   */

  /**
   * Screen 1: every Analytics Dashboard panel on one payload.
   *
   * One request, not one per panel: the KPI cards, application volume and
   * decision outcomes all describe the same month and have to reconcile, which
   * they cannot be relied on to do if each arrives from a different refresh.
   */
  /*
   * `office` is a department code, 'all', or undefined for "the server's
   * default for me" — the reader's own office, or every office for the super
   * admin. It is a request, not a filter: an office account asking for another
   * office gets a 403, and the answer's `scope` says whose figures came back.
   */
  dashboard: async (months: number, office?: string): Promise<ScopedComputed<DashboardReport>> => {
    const res = await api.get<{ data: DashboardReport; meta: AnalyticsProvenance; scope: AnalyticsScope }>(
      '/analytics/dashboard',
      { params: { months, office } },
    )
    return { data: res.data.data, meta: res.data.meta, scope: res.data.scope }
  },
  dashboardReport: (months: number, office?: string) =>
    downloadBlob(
      `/analytics/dashboard/report?months=${months}${office ? `&office=${encodeURIComponent(office)}` : ''}`,
      `analytics-dashboard${office && office !== 'all' ? `-${office.toLowerCase()}` : ''}.pdf`,
    ),

  /*
   * Report Generation. `office` follows the dashboard's rule: a request, not a
   * filter — the server answers an office account with its own office and
   * refuses any other.
   */
  reports: async (office?: string): Promise<{ data: ReportListItem[]; scope: AnalyticsScope }> => {
    const res = await api.get<{ data: ReportListItem[]; scope: AnalyticsScope }>('/analytics/reports', {
      params: { office },
    })
    return res.data
  },
  report: (key: ReportKey, from: string, to: string, office?: string) =>
    unwrap<LguReport>(api.get(`/analytics/reports/${key}`, { params: { from, to, office } })),
  reportCsv: (key: ReportKey, from: string, to: string, office?: string) => {
    const query = new URLSearchParams({ from, to })
    if (office) query.set('office', office)
    const suffix = office && office !== 'all' ? `-${office.toLowerCase()}` : ''
    return downloadBlob(`/analytics/reports/${key}/csv?${query.toString()}`, `${key}${suffix}-${from}-to-${to}.csv`)
  },

  /** Feature 7: per-office control charts over weekly review turnaround. */
  processingTime: (weeks: number) =>
    unwrapComputed<ProcessingTimeReport>(
      api.get('/analytics/processing-time', { params: { weeks } }),
    ),
  /**
   * Issue #102: the six offices compared, rather than charted one at a time.
   *
   * Same permission and the same window options as processingTime above, which
   * is not a coincidence to be tidied away — the two screens are read one after
   * the other by one person, and a window on one that does not exist on the
   * other invites comparing figures over different spans without noticing.
   *
   * No report companion: nobody has asked for a PDF of this one, and an export
   * is a second place for the printed figures to drift from the screen's.
   */
  officePerformance: (weeks: number) =>
    unwrapComputed<OfficePerformanceReport>(
      api.get('/analytics/office-performance', { params: { weeks } }),
    ),

  processingTimeReport: (weeks: number) =>
    downloadBlob(
      `/analytics/processing-time/report?weeks=${weeks}`,
      'processing-time-monitoring.pdf',
    ),

  /**
   * Recompute and re-store every figure set now, rather than waiting for 03:00.
   *
   * Slow by nature — it walks eight dataset variants over the whole register, a
   * few seconds in total — so the caller has to show a pending state rather than
   * assume this returns promptly. Resolves to what happened per dataset, because
   * a refresh can partly succeed and the screens would then mix fresh and stale
   * figures.
   */
  refresh: () => unwrap<AnalyticsRefreshResult>(api.post('/analytics/refresh')),
}

/* ── Admin ────────────────────────────────────────────────────────────── */

export interface AdminUserFilters extends PageParams {
  q?: string
  role?: string
  /** Narrow to one office — what the review screen's officer picker wants. */
  department_id?: number
  /** Tri-state: omit for both, true for active only, false for inactive only. */
  is_active?: boolean
  /** Leave citizens out — the Officer Assignment screen wants staff only. */
  staff?: boolean
}

export interface AdminBusinessFilters extends PageParams {
  q?: string
  /**
   * One status, or `retired` — the businesses removed from the register,
   * which the roster otherwise leaves out (checklist item 21). Retired is not
   * a status a business can be set to; it is a filter only.
   */
  status?: BusinessStatus | 'retired'
  /**
   * The order, from the endpoint's own whitelist — never a raw column.
   *
   * `dir` defaults per column on the server: newest-first for the three dates
   * and the money, A–Z for the two names, because that is the direction each
   * one is actually asked in.
   */
  sort?: 'registered' | 'name' | 'status_changed' | 'owner' | 'fees'
  dir?: 'asc' | 'desc'
  /**
   * Whether the OWNER is barred, as opposed to this shopfront.
   *
   * A blacklisting falls on the person and reaches every business they hold,
   * so this separates the businesses caught by somebody's finding from those
   * judged on their own conduct.
   */
  owner_blacklisted?: boolean
  /** Deferred permit fees: owing something, or clear. */
  fees?: 'owing' | 'clear'
  /** A registration with paperwork behind it, or one with none at all. */
  filed?: 'yes' | 'never'
  /**
   * When the business was registered, inclusive at both ends (`YYYY-MM-DD`).
   *
   * Inclusive matters: the server compares by DATE, because
   * `created_at <= '2026-09-27'` would exclude everything registered on the
   * 27th — midnight is the earliest moment of that day.
   */
  registered_from?: string
  registered_to?: string
}

/** Which audit rows to read. All optional; omitting every one reads the trail. */
export interface AuditLogFilters extends PageParams {
  action?: string
  /** Short model name — 'Business', 'User'. The API prepends the namespace. */
  auditable_type?: string
  auditable_id?: number
  /** The actor, by user id. */
  user_id?: number
  /**
   * Removals only — deletes and retires, which carry a copy of the record.
   * Sent as 1, not `true`: Axios writes a boolean as the string "true", which
   * Laravel's `boolean` rule refuses.
   */
  removed?: 1
  /** A named family of actions: every payment, receipt and payment-switch row. */
  group?: 'payments'
}

/**
 * Put the staff-directory filters on the wire in a shape the API accepts.
 *
 * `is_active` is the whole reason this exists. Axios serialises a boolean query
 * param as the string "true"/"false", and Laravel's `boolean` validation rule
 * accepts true, false, 1, 0, "1" and "0" — but NOT "true"/"false". So passing a
 * plain boolean through 422'd the entire directory and put the Officer
 * Assignment screen into an error state the moment anyone filtered by status.
 *
 * The API now folds those two spellings as well, so this is belt and braces —
 * but 1/0 is the unambiguous form and it is what this sends.
 */
function userParams(filters: AdminUserFilters): Record<string, unknown> {
  const { is_active, staff, ...rest } = filters
  const params: Record<string, unknown> = { ...rest }
  if (is_active !== undefined) params.is_active = is_active ? 1 : 0
  if (staff !== undefined) params.staff = staff ? 1 : 0
  return params
}

export const admin = {
  /**
   * The staff directory, alphabetical.
   *
   * Paged server-side. Asks for the ceiling because the review screen's officer
   * picker loads this and narrows to one department in the browser — pass
   * `department_id` instead and this can go back to a normal page.
   */
  users: (filters: AdminUserFilters = {}) =>
    unwrap<AdminUser[]>(
      api.get('/admin/users', {
        params: { per_page: PICKER_PAGE_SIZE, ...userParams(filters) },
      }),
    ),
  /** Same directory, keeping the page meta. Prefer this on the Users screen. */
  usersPage: (filters: AdminUserFilters = {}) =>
    unwrapPaged<AdminUser>(api.get('/admin/users', { params: userParams(filters) })),
  /** Real business roster for the Owner Status table (v2). Paged (default 50). */
  businesses: (filters: AdminBusinessFilters = {}) =>
    unwrap<AdminBusiness[]>(api.get('/admin/businesses', { params: filters })),
  /** Same roster, keeping the page meta. */
  /**
   * Who is barred from the register, with every business they hold.
   *
   * A separate call from the business roster because it answers a different
   * question — see BlacklistedOwner in types.ts.
   */
  blacklistedOwners: (params: { q?: string; page?: number; per_page?: number } = {}) =>
    unwrapPaged<BlacklistedOwner>(api.get('/admin/blacklisted-owners', { params })),

  /**
   * Lift a blacklisting from the owner and move every business they hold to
   * one status.
   *
   * ONE act, because the bar went on as one: a blacklisting falls on the
   * person and reaches everything they own, so releasing a single shopfront
   * left the register saying the owner is barred and one of their businesses
   * is not. `blacklisted` is not a choice here — they already are.
   */
  liftOwnerBlacklist: (ownerId: number, status: 'active' | 'flagged' | 'suspended', reason: string) =>
    unwrap<{
      owner_blacklisted: boolean
      status: BusinessStatus
      status_label: string
      businesses_moved: number
    }>(api.post(`/admin/owners/${ownerId}/lift-blacklist`, { status, reason })),

  /*
   * Business Owner Status, one row per owner [client, 5 October 2026]: the
   * roster of people, their status (Active or Blacklisted), and its history.
   */
  owners: (params: { q?: string; status?: 'active' | 'blacklisted'; page?: number; per_page?: number } = {}) =>
    unwrapPaged<AdminOwner>(api.get('/admin/owners', { params })),
  setOwnerStatus: (ownerId: number, status: 'active' | 'blacklisted', reason: string) =>
    unwrap<{ id: number; status: string; status_label: string; businesses_moved: number }>(
      api.post(`/admin/owners/${ownerId}/status`, { status, reason }),
    ),
  ownerHistory: (ownerId: number) =>
    unwrap<OwnerHistoryEntry[]>(api.get(`/admin/owners/${ownerId}/history`)),

  /** The names this office prints on its certificate, and setting them [client, 3 November 2026]. */
  certificateSignatories: () => unwrap<CertificateSignatories>(api.get('/certificate-signatories')),
  saveCertificateSignatories: (rows: { role: string; name: string | null }[]) =>
    unwrap<CertificateSignatories>(api.put('/certificate-signatories', { rows })),

  /*
   * Business Owners, as every office reads them [client, 20 October 2026]:
   * a list and one owner's profile, each scoped to the reader's caseload.
   */
  ownerDirectory: (params: { q?: string; status?: 'active' | 'blacklisted'; page?: number; per_page?: number } = {}) =>
    unwrapPaged<OwnerDirectoryRow>(api.get('/owner-profiles', { params })),
  ownerProfile: (ownerId: number) => unwrap<OwnerProfile>(api.get(`/owner-profiles/${ownerId}`)),

  businessesPage: (filters: AdminBusinessFilters = {}) =>
    unwrapPaged<AdminBusiness>(api.get('/admin/businesses', { params: filters })),
  /** Change a business's status with a reason (permission owner.manage_status; v2). */
  setBusinessStatus: (id: number, status: BusinessStatus, reason: string) =>
    unwrap<AdminBusiness>(api.post(`/admin/businesses/${id}/status`, { status, reason })),
  /*
   * `transferBusinessOwner` is gone from here.
   *
   * The endpoint stays — POST /admin/businesses/{business}/owner is where an
   * approved CHANGE OF OWNERSHIP amendment lands, which is a different
   * screen's job — but the Owner Status page no longer offers it [client,
   * 27 September 2026: *"sa owner status page, delete transfer ownership"*].
   * That page is about sanctions, and a control that hands a business to
   * somebody else sitting beside one that bars its owner is two unrelated
   * powers on one row.
   */
  /**
   * The roles an officer account may be given, with the labels the API holds.
   *
   * The screen used to carry its own list of four role names and its own map of
   * labels, so four of the city's seven offices could not be staffed at all and
   * three roles rendered as raw `obo_staff`. `roles.display_name` has held the
   * right words since the first migration.
   */
  roles: () => unwrap<AdminRole[]>(api.get('/admin/roles')),
  createUser: (body: AdminUserPayload) => unwrap<AdminUser>(api.post('/admin/users', body)),
  updateUser: (id: number, body: Partial<AdminUserPayload>) =>
    unwrap<AdminUser>(api.put(`/admin/users/${id}`, body)),
  /**
   * Toggle activation, and report what the change released.
   *
   * Deactivation hands the officer's open work back to their office, so the
   * caller needs the counts to say what happened rather than just that it did.
   */
  toggleActive: async (
    id: number,
  ): Promise<{ user: AdminUser; released: ReleasedCaseload | null }> => {
    const res = await api.post<{
      data: AdminUser
      meta?: { released?: ReleasedCaseload }
    }>(`/admin/users/${id}/toggle-active`)
    return { user: res.data.data, released: res.data.meta?.released ?? null }
  },
  /** What this officer is holding, and which colleagues could take it. */
  caseload: (id: number) => unwrap<AdminCaseload>(api.get(`/admin/users/${id}/caseload`)),
  /** Move it. `to_user_id: null` releases it to the office queue. */
  reassignCaseload: (id: number, body: CaseloadMovePayload) =>
    unwrap<CaseloadMove>(api.post(`/admin/users/${id}/reassign-caseload`, body)),
  /**
   * The other direction: give this officer work nobody in their office holds.
   *
   * Same permission as the move above — `oic.assign` names who handles a case
   * whichever way it travels — and the server checks every id is genuinely
   * free and genuinely theirs to be given before anything moves.
   */
  takeCases: (id: number, body: { cases: { kind: 'review'; id: number }[]; reason: string }) =>
    unwrap<{ total: number; to: { id: number; name: string } }>(
      api.post(`/admin/users/${id}/take-cases`, body),
    ),
  /*
   * The Officer-in-Charge register: every office's caseload in one list.
   *
   * The other side of `caseload` above — that one lists an OFFICER's cases and
   * moves them all; this lists CASES and moves one. Both write the same column,
   * so the two screens cannot disagree about who holds what.
   */
  oicAssignments: (filters: OicFilters = {}) =>
    unwrapPaged<OicAssignment, OicPageMeta>(api.get('/admin/oic-assignments', { params: filters })),
  /** The officers this one row may be moved to — its own office's, and active. */
  oicCandidates: (assignmentId: number) =>
    unwrap<OicCandidate[]>(api.get(`/admin/oic-assignments/${assignmentId}/candidates`)),
  auditLogs: async (
    pageOrFilters: number | AuditLogFilters = 1,
  ): Promise<{ data: AuditLog[]; lastPage: number; total: number }> => {
    // Historically this took a bare page number and several callers still pass
    // one; a filter object is the shape that can also ask about one record.
    const params = typeof pageOrFilters === 'number' ? { page: pageOrFilters } : pageOrFilters
    const res = await api.get<{ data: AuditLog[]; meta?: Partial<PageMeta> }>('/admin/audit-logs', {
      params,
    })
    return {
      data: res.data.data,
      lastPage: res.data.meta?.last_page ?? 1,
      total: res.data.meta?.total ?? res.data.data.length,
    }
  },
}

/* ── Importing the old register ───────────────────────────────────────── */

/*
 * The super admin's import (permission `data.import`). Upload a CSV → dry
 * run → confirm → import. Nothing reaches the register before `run`.
 */
export const legacyImports = {
  guide: () => unwrap<LegacyImportGuide>(api.get('/admin/legacy-imports/guide')),
  history: () => unwrap<LegacyImport[]>(api.get('/admin/legacy-imports')),
  show: (id: number) => unwrap<LegacyImport>(api.get(`/admin/legacy-imports/${id}`)),
  template: () => downloadBlob('/admin/legacy-imports/template', 'biztrack-legacy-import-template.csv'),
  /** Upload a CSV and dry-run it. */
  previewCsv: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return unwrap<LegacyImport>(
      api.post('/admin/legacy-imports/csv', form, { headers: { 'Content-Type': 'multipart/form-data' } }),
    )
  },
  /** Confirm a dry run. Small imports finish in the call; large ones come back queued. */
  run: (id: number) => unwrap<LegacyImport>(api.post(`/admin/legacy-imports/${id}/run`)),
}

/** Claim businesses from the old register, against the signed-in owner's surname. */
export const legacyClaim = {
  claim: (claimNumber: string) =>
    unwrap<{ claimed: number }>(api.post('/businesses/claim', { claim_number: claimNumber })),
}

/* ── Unread badges ────────────────────────────────────────────────────── */

export interface UnreadSummary {
  messages: number
  notifications: number
}

/**
 * What is waiting for the signed-in user, for the two nav badges.
 *
 * One call for both numbers: the nav draws them together on every screen, and
 * two polls would be two round trips on each one. Counts are scoped on the
 * server exactly like the conversations themselves — a badge that counted mail
 * the reader may not open would leak its existence as a number.
 */
export const unread = {
  summary: () => unwrap<UnreadSummary>(api.get('/unread-summary')),
}

/* ── Profile photo ────────────────────────────────────────────────────── */

/*
 * The rules for "Edit Profile Picture", in one place — the same reasoning as
 * pages/applicant/uploads.ts, which does this for application documents. Two
 * screens draw the avatar (Settings and Profile) and one of them uploads; a
 * second idea of "5 MB" or "JPG or PNG" living in a component is how a screen
 * starts accepting a file the API then refuses.
 *
 * These must agree with AuthController::updatePhoto — mimes:jpg,jpeg,png and
 * max:5120. Narrower than a document upload on purpose: an <img> cannot render
 * a PDF, and this is a face rather than an A4 scan.
 */
export const ACCEPTED_PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png']
export const PHOTO_ACCEPT_ATTR = '.jpg,.jpeg,.png'
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024

/**
 * Why this image cannot be sent, checked before it leaves the browser — so the
 * answer names the actual defect instead of arriving as a bare 422 after the
 * upload has already cost the user their connection.
 */
export function photoRejection(file: File): string | null {
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : ''
  if (!ACCEPTED_PHOTO_EXTENSIONS.includes(ext)) {
    return `“${file.name}” is not an image we can show. Choose a JPG or PNG.`
  }
  if (file.size === 0) {
    return `“${file.name}” is empty. Check the file opens on your device, then choose it again.`
  }
  if (file.size > MAX_PHOTO_BYTES) {
    return `“${file.name}” is ${formatBytes(file.size)}. The limit is 5 MB — try a smaller photo.`
  }
  return null
}

export const profilePhoto = {
  /**
   * The signed-in user's photo as a blob: URL, or null when they have none.
   *
   * Not an <img src="/api/v1/auth/profile/photo">: the route is behind Sanctum
   * and an img tag sends no Authorization header, so the browser would render a
   * broken image. Same fix as DocumentActions — fetch with the interceptor
   * attached, then hand the tag an object URL.
   *
   * The caller owns the URL and must revokeObjectURL it, or every save leaks
   * the previous image for the life of the tab.
   */
  objectUrl: async (): Promise<string | null> => {
    try {
      const res = await api.get('/auth/profile/photo', {
        responseType: 'blob',
      })
      return URL.createObjectURL(res.data as Blob)
    } catch (error) {
      // 404 is the ordinary "no photo set" answer, not a failure to report.
      if (axios.isAxiosError(error) && error.response?.status === 404) return null
      throw error
    }
  },

  upload: (file: File): Promise<User> => {
    const body = new FormData()
    body.append('photo', file)
    // POST, not PUT: PHP fills $_FILES from a multipart body only on POST.
    return unwrap<User>(api.post('/auth/profile/photo', body))
  },

  remove: (): Promise<User> => unwrap<User>(api.delete('/auth/profile/photo')),
}

/** One row of the super admin's Officer-in-Charge register. */
export interface OicAssignment {
  id: number
  application_id: number | null
  tracking_id: string | null
  application_type: string | null
  /** `ban`: the Business Account No. (BP-YYYY-NNNN), null until one is issued. */
  business: { id: number; name: string; ban?: string | null } | null
  office: { id: number; code: string; name: string } | null
  /** Null means nobody has taken it — on this screen, never a withheld value. */
  officer: { id: number; name: string; email: string } | null
  assigned_at: string | null
  completed_at: string | null
  status: string | null
  status_label: string | null
  application_status: string | null
  application_status_label: string | null
}

export interface OicCandidate {
  id: number
  name: string
  email: string
  department_id: number | null
  is_current: boolean
}

export interface OicFilters extends PageParams {
  department_id?: number
  holder?: 'assigned' | 'unassigned'
  /**
   * Whether the FILING behind the assignment is still live.
   *
   * `open` uses the same rule the officer directory counts by, so the two
   * screens describe one set. The Officer in Charge screen always sends it:
   * a decided filing's officer in charge cannot be changed — the endpoint
   * answers 422 — so listing those rows would offer an action that cannot
   * work.
   *
   * `finished` remains for a caller that wants the record of what was done.
   * No screen asks it today; Records is where that question belongs.
   */
  state?: 'open' | 'finished'
  q?: string
}

export interface OicPageMeta extends PageMeta {
  /** The offices to filter by, off the register rather than retyped here. */
  departments: { id: number; code: string; name: string }[]
  /**
   * How many of the register's assignments are on live filings, and how many
   * of THOSE have an officer.
   *
   * They were the bridge from a total that counted finished work down to the
   * figure the officer directory's Holding column shows. The Officer in Charge
   * screen asks only for open work now, so its total already is `open` — but
   * `open_assigned` still earns its place there, saying how much of the
   * movable work is actually on somebody's desk rather than waiting.
   *
   * `total` counts every assignment a name is on, finished ones included.
   * `open` are the ones on filings still live, and `open_assigned` of those
   * have an officer — which is exactly what the directory's Holding column
   * adds up to.
   *
   * Counted over the whole register, ignoring the page and every filter: a
   * reconciliation that moved with the view would reconcile nothing.
   */
  open: number
  open_assigned: number
}

/* ── Six-digit e-mail codes [checklist 2026-09-27, Register 1 and Login 5] ── */

/**
 * What the password step answers when a code is needed. Only returned while
 * the API has a real mailer; with mail off, /auth/login answers with the token
 * as it always has, so the sign-in page checks for `code_required` rather than
 * assuming either shape.
 */
export interface SignInCodeChallenge {
  code_required: true
  challenge: string
  /** Masked, e.g. `o••••@biztrack.local`: which inbox to open. */
  email: string
  expires_in_minutes: number
  /** Seconds before the resend button works. */
  resend_after: number
}

export const emailCodes = {
  verifySignIn: (challenge: string, code: string) =>
    unwrap<{ token: string; user: User }>(api.post('/auth/login/code', { challenge, code })),
  resendSignIn: async (challenge: string): Promise<{ message: string; resend_after: number }> => {
    const res = await api.post<{ message: string; data: { resend_after: number } }>('/auth/login/code/resend', {
      challenge,
    })
    return { message: res.data.message, resend_after: res.data.data.resend_after }
  },
  /** Confirm the signed-in owner's address; answers with the refreshed account. */
  confirmEmail: async (code: string): Promise<{ message: string; user: User }> => {
    const res = await api.post<{ message: string; data: User }>('/auth/email/verify-code', { code })
    return { message: res.data.message, user: res.data.data }
  },
  resendConfirm: async (): Promise<string> => {
    const res = await api.post<{ message: string }>('/auth/email/resend')
    return res.data.message
  },
  /**
   * E-mail the code a password change needs, or a new one [Edit Settings].
   * Carries the current password because the API checks it before sending
   * anything. `code_required: false` means mail is off and the change goes
   * through on the password alone.
   */
  requestPasswordCode: async (currentPassword: string): Promise<PasswordCodeSent> => {
    const res = await api.post<{ message?: string; data: PasswordCodeSent }>('/auth/password/code', {
      current_password: currentPassword,
    })
    return { ...res.data.data, message: res.data.message }
  },
}

export type PasswordCodeSent =
  | { code_required: false; message?: string }
  | {
      code_required: true
      message?: string
      /** Masked, e.g. `o••••@biztrack.local`. */
      email: string
      expires_in_minutes: number
      resend_after: number
    }

/* ── Office hours [checklist 2026-09-27, Login 6] ─────────────────────────── */

export interface OfficeHoursStatus {
  open: boolean
  /** 'open' or 'closed' while the Debug page forces the notice; null when the clock decides. */
  forced?: 'open' | 'closed' | null
  /** The server's clock, in Manila time. Never the browser's. */
  now: string
  timezone: string
  opens: string
  closes: string
  days: number[]
}

export const officeHours = {
  get: () => unwrap<OfficeHoursStatus>(api.get('/office-hours')),
}

/* ── System notices ───────────────────────────────────────────────────── */

/**
 * What every signed-in screen must say about the Debug page's switches: today
 * only the pretend date for renewals, which puts a banner over the app while
 * it is set (components/PretendDateBanner).
 */
export interface SystemNotices {
  /** "2027-01-25" while renewal dates are simulated, otherwise null. */
  pretend_date: string | null
}

export const systemNotices = {
  get: () => unwrap<SystemNotices>(api.get('/system-notices')),
}

/**
 * Fired after the Debug page changes something every screen shows, so the
 * banner asks again now instead of at its next poll.
 */
export const SYSTEM_NOTICES_CHANGED = 'biztrack:system-notices-changed'

/**
 * Whether the sign-in form must carry a captcha. The Debug page can switch a
 * configured captcha off; the form then neither draws nor demands it.
 */
export const signInOptions = {
  get: () => unwrap<{ captcha: boolean }>(api.get('/auth/sign-in-options')),
}
