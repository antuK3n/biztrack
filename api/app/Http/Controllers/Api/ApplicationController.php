<?php

namespace App\Http\Controllers\Api;

use App\Support\QueueSummary;
use App\Enums\ApplicationStatus;
use App\Enums\ApplicationType;
use App\Http\Controllers\Controller;
use App\Http\Resources\ApplicationListResource;
use App\Http\Resources\ApplicationResource;
use App\Http\Resources\StatusHistoryResource;
use App\Models\Application;
use App\Models\ApplicationCorrection;
use App\Models\ApplicationDocument;
use App\Models\Business;
use App\Models\PaymentProof;
use App\Models\Permit;
use App\Services\FeeCalculator;
use App\Services\WorkflowService;
use App\Support\AmendableFields;
use App\Support\AmendmentScope;
use App\Support\AnnualInspection;
use App\Support\ApplicationVisibility;
use App\Support\Audit;
use App\Support\ContactRules;
use App\Support\RenewablePermit;
use App\Support\RenewalScope;
use App\Support\RenewalWindow;
use App\Support\RequiredDocuments;
use App\Support\ReturnTargets;
use App\Support\StoreysRequired;
use App\Support\Tin;
use App\Support\Zoning\PinZone;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\ValidationException;

/**
 * Application lifecycle. All state changes are delegated to WorkflowService —
 * this controller never mutates applications.status directly.
 */
class ApplicationController extends Controller
{
    public function __construct(private WorkflowService $workflow) {}

    private array $fullEager = [
        'business.address.barangay', 'business.lines.psicCode', 'applicant', 'permitTypes',
        // What the applicant put right after a return — read by the officer's
        // sheet, and empty on every filing that was never returned.
        'corrections',
        // And what BPLO asked about each of those fields.
        'returnNotes',
        // What an amendment asks to change; empty on every other filing.
        'requestedChanges',
        /*
         * BPLO items 11 / 12 — the named person.
         *
         * `BusinessResource` serialises `owner` behind `whenLoaded('owners')`,
         * so without this the KEY IS ABSENT from the payload rather than null,
         * and the wizard reopening a draft reads `undefined` and blanks the
         * name, suffix and gender the applicant had already given. Silent, and
         * only visible on a reopen — which is exactly how it was found.
         */
        'business.owners',
        'documents.documentType', 'feeAssessment', 'payments',
        // ApplicationVisibility::readsDocument reads who asked for a reply.
        'documents.requestResponses.officerRequest:id,department_id',
        'assignments.department', 'assignments.officer',
        'inspections.department', 'inspections.inspector',
        /*
         * InspectionResource emits an `application` stub, so the relation has to
         * be here. It was not, and the resource lazy-loaded it one row at a time
         * — a query per inspection on every application detail view.
         *
         * The stub carries `business` and `address` (docs/api-contract.md
         * §Inspections). Narrowing the select to id + tracking_id meant the
         * business relation was never loaded, so the resource emitted
         * `business: null` — which every reader takes to mean "removed from the
         * register". The business was alive; only the query was missing. Those
         * are different facts and the payload was stating the wrong one
         * (checklist item 87).
         *
         * `business_id` joins the select because the relation cannot resolve
         * without its foreign key. The chain costs four constant queries, not one
         * per inspection: every inspection on a filing shares one application row.
         */
        'inspections.application:id,tracking_id,business_id',
        'inspections.application.business.address.barangay',
        'permits.permitType', 'permits.business', 'permits.application',
        /*
         * The transition log. Two constant queries, and it keeps
         * `status_history` from being a field that is present but empty on the
         * one endpoint named after the whole record — a reader who trusted that
         * would conclude a filing had never moved.
         */
        'statusHistory.changedBy:id,name',
    ];

    /**
     * The filing list. Paginated, newest first.
     *
     * Unpaged this returned 1,668 rows and 832 KB to the super admin — every
     * filing in the register on one request, most of them years decided. The
     * ordering was already right; the bound was the missing half.
     *
     * `q` is capped because it goes into two LIKE patterns: an unbounded search
     * string is a free full-table scan per keystroke on a register this size.
     */
    public function index(Request $request): JsonResponse
    {
        $request->validate([
            // Comma-separated, so `max:40` no longer fits a whole stage. 120 is
            // the same ceiling `q` carries and holds every status name at once.
            'status' => ['sometimes', 'string', 'max:120'],
            'type' => ['sometimes', 'string', 'max:40'],
            'q' => ['sometimes', 'nullable', 'string', 'max:120'],
            'per_page' => ['sometimes', 'integer'],
            'page' => ['sometimes', 'integer', 'min:1'],
        ]);

        // `applicant` is two columns and one query for the whole page; without
        // it ApplicationListResource emits a null recipient and the request
        // composer cannot name who it is writing to (item 89).
        $query = Application::with([
            // `ban` for the register's Business Account No. column.
            'business:id,name,ban,president_officer_name', 'applicant:id,name', 'permitTypes:id,code,name',
            // The Manage Applications row's summary from the form (QueueSummary).
            ...QueueSummary::EAGER,
            // The issued certificates, for the Track row to say "Suspended" on
            // a Mayor's Permit whose pivot still reads approved (5 October 2026).
            'permits:id,application_id,permit_type_id,status,suspended_for_permit_type_id',
            // ...and what it is suspended for, named on that row.
            'permits.suspendedFor:id,name,issuing_department_id',
            'permits.suspendedFor.department:id,name',
        ]);

        // Owners see their own; an office sees the filings routed to it; BPLO
        // and the super admin see the register. A 403 on show would mean
        // nothing if the list still leaked the row (checklist item 56).
        ApplicationVisibility::scope($query, $request->user());

        /*
         * Who holds each filing at BPLO, for the two readers of the register:
         * the Pending Payment tab shows it, and offers Mark as paid only to the
         * holder (thesis panel, matrix item 1). Not loaded for owners or the
         * clearance offices, whose screens have no use for it.
         */
        if ($request->user()->hasPermission('application.view_any_office')) {
            $query->with(['bploAssignment.officer:id,name', 'bploAssignment.department:id,code,name']);
        }

        /*
         * `status` takes a list, not just one value: ?status=submitted,pending_payment
         *
         * The officer queue's Pending Payment tab asks for a whole *stage* of the
         * flow, and a stage is more than one status. It has to arrive as one
         * request because `meta.total` is what the screen prints beside the rows:
         * two requests would have to be added up in the browser, and a total
         * assembled from pages is the exact failure the two existing tabs were
         * built to avoid (see AssignmentController::index).
         *
         * Unknown values are deliberately NOT dropped here, which is where this
         * parts company with AssignmentController's identical-looking filter.
         * That feed is already narrowed to one office, so widening it on a typo
         * costs a few extra rows; this one is every filing in the city. A
         * misspelt status must keep returning nothing — the way `where()` always
         * did — because the failure mode of the alternative is handing back the
         * whole register, and that is a leak wearing a filter's clothes.
         */
        if ($status = $request->query('status')) {
            $wanted = array_values(array_filter(
                array_map('trim', explode(',', (string) $status)),
                fn (string $s) => $s !== '',
            ));
            $query->whereIn('status', $wanted);
        }
        if ($type = $request->query('type')) {
            $query->where('application_type', $type);
        }
        if ($q = $request->query('q')) {
            $query->where(function ($sub) use ($q) {
                $sub->whereLike('tracking_id', "%{$q}%")
                    ->orWhereHas('business', fn ($b) => $b->whereLike('name', "%{$q}%")->orWhereLike('ban', "%{$q}%"));
            });
        }

        $apps = $query->orderByDesc('created_at')
            ->orderByDesc('id')
            ->paginate($this->perPage($request));

        /*
         * Whether the owner's counter receipt is in, for the same two readers:
         * a Pending Payment card says "Waiting for the owner's receipt." or
         * names the receipt, and offers Mark as paid only once it is there
         * (Ken, 3 November 2026). Two queries for the page, never one a row.
         */
        if ($request->user()->hasPermission('application.view_any_office')) {
            $pending = PaymentProof::pendingForEach(array_map(fn (Application $a) => $a->id, $apps->items()));
            foreach ($apps->items() as $app) {
                $app->setRelation('pendingProof', $pending[$app->id] ?? null);
            }
        }

        return response()->json([
            'data' => ApplicationListResource::collection($apps->items()),
            'meta' => $this->pageMeta($apps),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'business_id' => ['required', 'exists:businesses,id'],
            'application_type' => ['required', 'in:new,renewal,amendment'],
            // The applicant's own name for this filing; blank falls back to the
            // business name everywhere it is displayed.
            'title' => ['sometimes', 'nullable', 'string', 'max:120'],
            /*
             * The three MCG-BPLO-FO-002 prints, which is one more than the
             * ordinance provides for.
             *
             * Revenue Code Sec. 2N allows annual (first 20 days of January) and
             * quarterly (first 20 days of January, April, July and October).
             * There is no semi-annual instalment in the Code — but the renewal
             * form the city hands out at the counter prints one, so an
             * applicant can and does tick it, and refusing the answer here
             * would make BizTrack unable to record a paper filing faithfully.
             *
             * Recorded, not acted on. Nothing downstream splits a bill.
             *
             * ── Annual only, since 5 October 2026 ─────────────────────────
             *
             * Client: *"remove the Annually, Semi-annually, and Quarterly
             * options in the renewal … every payment is annually so that the
             * business owner only pays one time"* — and asked whether to keep
             * a one-option box: *"Remove the question entirely."* The wizard
             * no longer asks, so only `annual` is accepted. The column, its
             * `annual` default and the resource field stay: filings recorded
             * before this date hold the other two, and reports read them.
             */
            'payment_mode' => ['sometimes', 'in:annual'],
            /*
             * RA 10173 consent, kept with the FILING it was given for.
             *
             * `applications.data_privacy_consent` has been on this table the
             * whole time and nothing wrote it: the wizard held the tick in React
             * state, sent it nowhere, and lost it on every reload. So the
             * applicant was re-asked each time they reopened a draft — which
             * teaches people to tick without reading — and the register kept no
             * evidence of a consent it refuses to proceed without.
             *
             * `boolean` and not `accepted` here, deliberately. A draft is saved
             * half-answered by design and an untidied `false` is a real state
             * (they have not ticked it yet); `accepted` would reject the
             * autosave of a draft that is simply unfinished. The requirement is
             * enforced at submit(), which is the moment it actually matters.
             *
             * No separate timestamp: the filing already carries `created_at` and
             * `submitted_at`, and consent is required to submit, so "before
             * submitted_at" is already in the record. A second date column would
             * restate what two existing ones say.
             */
            'data_privacy_consent' => ['sometimes', 'boolean'],
            /*
             * `required_without` rather than `required`.
             *
             * A renewal that names the permits it carries forward has
             * already said which types it is for — a permit HAS a type —
             * and demanding both made a caller restate a fact the first
             * answer contains. Found on 1 October 2026 filing a renewal
             * through the API: `prior_permit_ids: [19]` was refused with
             * "The permit type ids field is required", about permit 19,
             * whose type the server can read.
             *
             * Still accepted when sent, and still what wins: the wizard
             * sends both, and a NEW filing has no prior permit to derive
             * anything from, so it remains required there. Only the
             * redundancy goes.
             */
            'permit_type_ids' => ['required_without_all:prior_permit_id,prior_permit_ids', 'array', 'min:1'],
            'permit_type_ids.*' => ['exists:permit_types,id'],
            'prior_permit_id' => ['nullable', 'exists:permits,id'],
            /*
             * Every permit the renewal covers. `prior_permit_id` above stays
             * the primary — the renewal chain is keyed on it and analytics
             * counts it — and this is the full set the counter was told about.
             * Sent as well as, never instead of, the primary: a caller that
             * sends only this array still gets a chain-keyed filing because
             * the first id becomes the primary below.
             */
            'prior_permit_ids' => ['sometimes', 'array'],
            'prior_permit_ids.*' => ['exists:permits,id'],
            ...$this->amendmentRules(),
            ...$this->feeProfileRules($request),
        ]);

        $business = Business::findOrFail($data['business_id']);
        abort_unless($business->owner_user_id === $request->user()->id, 403, 'This business is not yours.');

        if ($business->isBlockedFromApplying()) {
            throw ValidationException::withMessages([
                'business_id' => [$business->filingBlockReason()],
            ]);
        }

        /*
         * Every prior permit named — primary and set alike — must belong to
         * this business.
         *
         * Checked as one list rather than the primary alone. When the dialog
         * became multi-select the old single check would have waved through an
         * array holding another shop's permit as long as the primary was
         * clean, which is the same hole in a wider doorway: office separability
         * is a boundary, and a filing that names a permit it has no claim to is
         * how a reader learns about a business it may not see.
         */
        $priorIds = $this->priorPermitIds($data);
        if ($priorIds !== []) {
            $ownedCount = $business->permits()->whereKey($priorIds)->count();
            abort_unless(
                $ownedCount === count($priorIds),
                422,
                'A selected prior permit does not belong to this business.'
            );
        }

        /*
         * And how MANY it may name — one. `RenewalScope` carries the rule
         * and the reason; `PriorPermitController` asks the same question on
         * the other door to this answer.
         */
        if ($refusal = RenewalScope::refusal($priorIds)) {
            abort(422, $refusal);
        }

        /*
         * And each of them must still be renewable — not revoked, not already
         * renewed, not already being renewed. `RenewablePermit` says why.
         * Renewals only: an amendment names its permit to alter it, which is a
         * different question.
         */
        if (
            $data['application_type'] === ApplicationType::Renewal->value
            && ($refusal = RenewablePermit::refusal($priorIds))
        ) {
            throw ValidationException::withMessages(['prior_permit_id' => [$refusal]]);
        }

        /*
         * And, for a renewal, still the permit to renew: not already replaced,
         * not already being renewed by another submitted filing
         * (`RenewalWindow::claimRefusal`, 5 October 2026). Here as well as at
         * submit because the picker hides such a permit and the API should
         * not take what the screen would never offer.
         */
        if ($data['application_type'] === ApplicationType::Renewal->value) {
            foreach (Permit::with('permitType')->whereKey($priorIds)->get() as $prior) {
                if ($refusal = RenewalWindow::claimRefusal($prior)) {
                    throw ValidationException::withMessages(['prior_permit_id' => [$refusal]]);
                }
            }
        }

        /*
         * An amendment names the Business Permit and nothing else, and one
         * may be open per business at a time (`AmendmentScope`, 5 October
         * 2026). Checked at create so an API caller hears it before filling
         * in a form that could never be approved.
         */
        if ($data['application_type'] === ApplicationType::Amendment->value) {
            $refusal = AmendmentScope::refusal($priorIds, $data['permit_type_ids'] ?? null)
                ?? AmendmentScope::standingRefusal($priorIds)
                ?? AmendmentScope::openRefusal($business->id);
            if ($refusal !== null) {
                throw ValidationException::withMessages(['application_type' => [$refusal]]);
            }
        }

        $app = Application::create([
            'business_id' => $business->id,
            'applicant_user_id' => $request->user()->id,
            'application_type' => $data['application_type'],
            'title' => $this->cleanTitle($data['title'] ?? null),
            'status' => ApplicationStatus::Draft,
            'prior_permit_id' => $priorIds[0] ?? null,
            /*
             * `prior_permit_declared_none` is NOT written here any more.
             *
             * It recorded the applicant ticking "my permit was issued on
             * paper" — an escape the client retired on 18 September 2026: no
             * permit is ever renewed on a manual system, so a renewal names the
             * permit it carries forward or it is not a renewal at all.
             *
             * The COLUMN stays. One approved filing in the register holds it
             * true, and that was a real answer honestly given under the rule of
             * the day; dropping the column would erase it. Nothing writes it
             * from here on, so it defaults false and reads as history.
             */
            'payment_mode' => 'annual',
            'data_privacy_consent' => (bool) ($data['data_privacy_consent'] ?? false),
            // Classified on the way in, so the filing RECORDS the basis it was
            // assessed on rather than having it re-derived later against a
            // reference table that may since have been corrected.
            'fee_profile' => $this->classifyFeeProfile($data['fee_profile'] ?? null),
            ...$this->amendmentAttributes($data, $data['application_type']),
        ]);
        /*
         * The types the caller gave, or the ones its prior permits carry.
         *
         * Derived only when the key is absent — a caller that sends the
         * array means it, including a renewal adding a permit the business
         * does not hold yet, and second-guessing that would quietly drop a
         * permit somebody asked for.
         *
         * `unique`, because two prior permits of the same type is an
         * ordinary case — last year's and the year before's — and syncing
         * a duplicated id would not fail, it would just be untidy.
         */
        $typeIds = $data['permit_type_ids']
            ?? Permit::whereIn('id', $priorIds)->pluck('permit_type_id')->unique()->values()->all();

        $app->permitTypes()->sync($typeIds);
        $app->priorPermits()->sync($priorIds);
        $this->syncLineCapitalization($app);

        Audit::log('application.created', $app);

        return response()->json([
            'data' => new ApplicationResource($app->load($this->fullEager)),
        ], 201);
    }

    public function show(Request $request, Application $application): JsonResponse
    {
        $this->authorizeView($request, $application);

        /*
         * ── When the APPLICANT opened their own draft ─────────────────
         *
         * The drafts list sorts on this, under an option the client asked
         * to call "Last opened" — so it has to be opens that move it, not
         * saves. `updated_at` answers the other question and is left alone.
         *
         * Narrow on purpose. Only a DRAFT, because a submitted filing is
         * not something anybody resumes; only its OWNER, because an
         * officer reading a filing has not opened the applicant's draft;
         * and `timestamps: false` so this write does not move `updated_at`
         * and turn every read into a phantom edit.
         */
        if ($application->status === ApplicationStatus::Draft
            && $application->applicant_user_id === $request->user()?->id) {
            $application->forceFill(['last_opened_at' => now()])->saveQuietly();
        }

        return response()->json([
            'data' => new ApplicationResource($application->load($this->fullEager)),
        ]);
    }

    public function update(Request $request, Application $application): JsonResponse
    {
        $this->authorizeOwner($request, $application);
        /*
         * ── A RETURNED filing is editable, and that is the whole point ───
         *
         * Draft-only until 28 September 2026, which quietly broke half the
         * targeted-return feature. BPLO can tick any of thirty fields when it
         * sends a filing back; fifteen of them are single values the
         * corrections route writes, and the other fifteen are whole sections
         * — the line-of-business table, the uploaded documents, the owner's
         * name parts — which only the wizard can edit. The wizard could not
         * open a returned filing, so a return naming one of those reached the
         * applicant with no way to answer it.
         *
         * "Returned for revision" means the applicant is meant to revise it.
         * The rest of the flow already reads it that way: DocumentController,
         * OfficeFormController and the amendment routes all pair Draft with
         * Returned, and `resubmit` exists to carry it back. This guard was the
         * odd one out.
         *
         * `submit` and `destroy` below stay Draft-only on purpose: a returned
         * filing goes back through `resubmit`, and a filing the city has
         * already seen is cancelled rather than deleted.
         */
        abort_unless(
            in_array($application->status, [
                ApplicationStatus::Draft,
                ApplicationStatus::Returned,
            ], true),
            422,
            'Only a draft or a returned application can be edited.'
        );

        $data = $request->validate([
            'business_id' => ['sometimes', 'exists:businesses,id'],
            'title' => ['sometimes', 'nullable', 'string', 'max:120'],
            'permit_type_ids' => ['sometimes', 'array', 'min:1'],
            'permit_type_ids.*' => ['exists:permit_types,id'],
            // Annual only since 5 October 2026 — see the note in store().
            'payment_mode' => ['sometimes', 'in:annual'],
            // See the note on the same key in store(): `boolean`, not
            // `accepted`, because a draft may legitimately be saved before the
            // applicant has ticked it. submit() is the gate.
            'data_privacy_consent' => ['sometimes', 'boolean'],
            ...$this->amendmentRules(),
            ...$this->feeProfileRules($request),
        ]);

        /*
         * What is being amended can change while the draft is open — an
         * applicant who ticked Location and then realised ownership moved too
         * has to be able to say so. Keyed on any of the four being present so a
         * fee-profile-only autosave does not blank the answer.
         */
        if (array_intersect_key($data, array_flip(self::AMENDMENT_INPUTS))) {
            $application->update(
                $this->amendmentAttributes($data, $application->application_type?->value)
            );
        }

        if (array_key_exists('title', $data)) {
            $application->update(['title' => $this->cleanTitle($data['title'])]);
        }
        if (isset($data['business_id'])) {
            $business = Business::findOrFail($data['business_id']);
            abort_unless($business->owner_user_id === $request->user()->id, 403, 'This business is not yours.');
            $application->update(['business_id' => $business->id]);
        }
        if (isset($data['permit_type_ids'])) {
            // The same door store() guards, for an amendment's types.
            if ($application->application_type === ApplicationType::Amendment
                && ($refusal = AmendmentScope::refusal([], $data['permit_type_ids']))) {
                throw ValidationException::withMessages(['permit_type_ids' => [$refusal]]);
            }
            $application->permitTypes()->sync($data['permit_type_ids']);
        }
        if (array_key_exists('fee_profile', $data)) {
            $application->update(['fee_profile' => $this->classifyFeeProfile($data['fee_profile'])]);
            $this->syncLineCapitalization($application);
        }
        if (isset($data['payment_mode'])) {
            $application->update(['payment_mode' => $data['payment_mode']]);
        }
        /*
         * `array_key_exists`, not `isset`: the value is a boolean and `false` is
         * a real answer. `isset` would have made UNTICKING the box impossible —
         * the write would be skipped and the stored `true` would stand, so an
         * applicant who changed their mind would find the box ticked again next
         * time and the record still saying they had agreed.
         */
        if (array_key_exists('data_privacy_consent', $data)) {
            $application->update(['data_privacy_consent' => (bool) $data['data_privacy_consent']]);
        }

        Audit::log('application.updated', $application);

        return response()->json([
            'data' => new ApplicationResource($application->fresh()->load($this->fullEager)),
        ]);
    }

    public function submit(Request $request, Application $application): JsonResponse
    {
        $this->authorizeOwner($request, $application);
        if ($application->status !== ApplicationStatus::Draft) {
            throw ValidationException::withMessages(['status' => ['Only draft applications can be submitted.']]);
        }

        /*
         * No consent, no filing.
         *
         * The wizard already disables Submit without the tick, and that is not
         * enough for this one: consent under RA 10173 is the lawful basis for
         * processing everything else on the form, so "the browser would not have
         * let you" is a poor answer to give afterwards. Checked here for the
         * same reason the amendment gate below is — the browser is not the only
         * way into this endpoint.
         *
         * At submit rather than at create, because drafts autosave
         * half-answered by design and the tick is on step 1 of seven.
         */
        if (! $application->data_privacy_consent) {
            throw ValidationException::withMessages([
                'data_privacy_consent' => ['Agree to the Data Privacy Consent before submitting this application.'],
            ]);
        }

        /*
         * A suspended or blacklisted business cannot file — checked HERE as well
         * as at create.
         *
         * store() has always had this gate, and on its own it only asks whether
         * the business was in good standing on the day the draft was started.
         * Drafts autosave and sit for weeks, so a business suspended in the
         * meantime carried every draft it already had straight past the block:
         * the filing landed in an office queue, was worked, and the suspension
         * that was supposed to stop it never came up. The state that matters is
         * the one at the moment the filing is actually made.
         *
         * `loadMissing` rather than a fresh query — submit() already touches the
         * business through syncLineCapitalization below.
         *
         * Second of two gates that arrived here independently. Consent runs
         * first because it is the lawful basis for processing the form at all;
         * this one is the LGU's own answer about whether the business may file.
         * Neither subsumes the other, so both stand.
         */
        $application->loadMissing('business');
        if ($application->business?->isBlockedFromApplying()) {
            throw ValidationException::withMessages([
                'business_id' => [$application->business->filingBlockReason()],
            ]);
        }

        /*
         * Checklist items 82/84 — an amendment amending nothing is not a filing.
         *
         * The GATE moved rather than went: it is now the `requested_changes`
         * check further down, which asks the same thing more precisely. Ticking
         * "Location" said a category; naming a new street address says the
         * amendment. The client removed the tick boxes from this form on
         * 19 September 2026 — two answers to one question, in two vocabularies
         * that did not line up — so a gate reading the ticks would now refuse
         * every amendment ever filed.
         *
         * `has_amendments` is still SET here, because it is a column several
         * readers take as "this filing changes something" and an amendment that
         * reached submission plainly does. Derived rather than asked for: it
         * cannot disagree with the requested changes if it is computed from
         * their existence.
         */
        if ($application->application_type === ApplicationType::Amendment) {
            $application->update(['has_amendments' => true]);
        }

        /*
         * A renewal of nothing is not a renewal.
         *
         * `prior_permit_id` is what makes a renewal a renewal and an amendment
         * an amendment: it names the permit being carried forward or altered.
         *
         * When this gate was written the register held 756 renewals and 749 of
         * them carried it; the seven that did not got there because null was
         * accepted as an answer without anyone ever having to give it. Measured
         * again on 18 September 2026, after the register was rebuilt: 2
         * renewals, 1 of them naming no permit — the DemoSeeder row, approved
         * and terminal. Smaller numbers, same hole.
         *
         * ── The paper escape is closed (client, 18 September 2026) ───────────
         *
         * There used to be a second way past this gate: the applicant ticking
         * "no BizTrack permit", recorded as `prior_permit_declared_none`. It
         * existed because year one was expected to be mostly renewals of
         * permits issued by the old counter process. The client has since ruled
         * that case out — *"There could be no cases where the permit was
         * renewed on a different/manual system"* — which makes a renewal naming
         * no permit not an escape but a mis-filed NEW application, and one of
         * those is already in the register.
         *
         * So the gate is unconditional again. The clause reading
         * `prior_permit_declared_none` was removed rather than left as dead
         * tolerance: the single filing that holds it true is `approved` and
         * terminal, so it can never reach this gate again, and a clause nothing
         * can set is one a future reader has to work out the meaning of.
         *
         * At submit rather than create, for the same reason as the amendment
         * gate above: drafts autosave half-answered by design. And on the
         * server as well as in the wizard, because the browser is not the only
         * way into this endpoint.
         */
        if (
            in_array($application->application_type, [ApplicationType::Renewal, ApplicationType::Amendment], true)
            && $application->prior_permit_id === null
        ) {
            $verb = $application->application_type === ApplicationType::Renewal ? 'renewing' : 'amending';

            throw ValidationException::withMessages([
                'prior_permit_id' => ["Say which permit you are {$verb} — pick it from this business’s permits. If it holds none, file a New Application instead."],
            ]);
        }

        /*
         * ── And it must be renewed inside its window ─────────────────────
         *
         * Immediately after the gate above, because "which permit" is the
         * more fundamental question and a filing that names none should
         * hear that first rather than be told its unnamed permit is out of
         * season.
         *
         * Both bounds are OFF by default (`config/biztrack.php`), so this
         * refuses nothing until the LGU says what the window is — see
         * `RenewalWindow` for why it was written before the answer arrived
         * and why the business permit is never bound by it.
         *
         * Every prior permit is checked, not just the first. A renewal can
         * carry several (`prior_permit_ids`), and passing because the one
         * in `prior_permit_id` happened to be in season would let the rest
         * through unexamined.
         *
         * At submit and on the server, for the same reasons the gate above
         * is: drafts autosave half-answered by design, and the browser is
         * not the only way into this endpoint.
         */
        if ($application->application_type === ApplicationType::Renewal) {
            $application->loadMissing('priorPermits.permitType');

            /*
             * Before the window: a permit that was revoked or renewed while
             * this sat as a draft is not renewable in any season, and saying
             * "come back in January" about it would send the applicant back
             * for nothing. The same goes for one another filing submitted
             * first — two drafts of one permit may exist, one may go in.
             */
            $refusal = RenewablePermit::refusal([
                $application->prior_permit_id,
                ...$application->priorPermits->pluck('id')->all(),
            ], $application->id);
            if ($refusal !== null) {
                throw ValidationException::withMessages([
                    'prior_permit_id' => [$refusal],
                ]);
            }

            foreach ($application->priorPermits as $prior) {
                $refusal = RenewalWindow::refusalFor($prior, null, $application);
                if ($refusal !== null) {
                    throw ValidationException::withMessages([
                        'prior_permit_id' => [$refusal],
                    ]);
                }
            }
        }

        /*
         * ── An amendment is of the Business Permit, one at a time ────────
         *
         * `AmendmentScope` (5 October 2026). Again at submit, because a
         * draft can outlive the check at create: the other amendment may
         * have been submitted since, and the types may have been edited.
         */
        if ($application->application_type === ApplicationType::Amendment) {
            $application->loadMissing('priorPermits');
            $refusal = AmendmentScope::refusal(
                [$application->prior_permit_id, ...$application->priorPermits->pluck('id')->all()],
                $application->permitTypes()->pluck('permit_types.id')->all(),
            ) ?? AmendmentScope::standingRefusal([$application->prior_permit_id, ...$application->priorPermits->pluck('id')->all()])
                ?? AmendmentScope::openRefusal($application->business_id, $application);
            if ($refusal !== null) {
                throw ValidationException::withMessages(['application_type' => [$refusal]]);
            }
        }

        /*
         * ── An amendment must say what the detail changes TO ─────────────────
         *
         * Ordered AFTER the prior-permit gate deliberately. "Which permit are
         * you amending" is the more fundamental question, and an amendment that
         * names none should hear about that first rather than be sent to fill in
         * details for a permit it has not identified.
         *
         * Section A above says WHAT changed. This checks they said what it
         * changed to, which is the whole of
         * This checks that they said what it changed to, which is the whole of
         * what the LGU's Amendment Form asks for: every box on that paper has a
         * blank beside it for the new value.
         *
         * Without this an amendment could reach BPLO carrying a tick and
         * nothing else, and `approveAmendment()` would apply an empty set:
         * the register unchanged, the permit reprinted identically, the filing
         * closed as approved. A filing that succeeds at doing nothing is worse
         * than one that is refused, because everybody downstream believes it
         * worked.
         */
        if (
            $application->application_type === ApplicationType::Amendment
            && $application->requestedChanges()->whereNotNull('new_value')->doesntExist()
        ) {
            throw ValidationException::withMessages([
                'requested_changes' => [
                    'Fill in at least one new detail under New Details. An amendment has to say '
                    .'what the detail should say now, not only that it changed.',
                ],
            ]);
        }

        /*
         * A new owner needs a Surname and a Given Name, as requested rather
         * than merged with the record — see `ownershipNameRefusal`. The wizard
         * checks the same on its step (client, 10 November 2026).
         */
        if ($application->application_type === ApplicationType::Amendment) {
            // Every row: a "none" middle name or suffix (null) counts too.
            $ownerRefusal = AmendableFields::ownershipNameRefusal(
                $application->requestedChanges()->pluck('new_value', 'field')->all(),
            );

            if ($ownerRefusal !== null) {
                throw ValidationException::withMessages(['requested_changes' => [$ownerRefusal]]);
            }
        }

        /*
         * ── Not where the zone at the pin clearly does not allow it ──────────
         *
         * The wizard stops the owner on Location & Zoning when the zone under
         * their pin clearly does not allow their line of business (Ken, 5
         * October 2026). This is the same rule, and the same sentence, on the
         * server, so a filing cannot be made around the wizard: a new filing
         * on its pin and line, an amendment only when it moves the business or
         * changes its line. Anything unclear passes; see PinZone.
         */
        $zoning = PinZone::refusalFor($application);
        if ($zoning !== null) {
            throw ValidationException::withMessages(['zoning' => [$zoning]]);
        }

        /*
         * ── The required documents are uploaded ──────────────────────────
         *
         * Last of the gates, because "which permit" and "what changes" are
         * answers the list itself depends on (an amendment's documents follow
         * its boxes). Server-side since 5 October 2026, when a filing with no
         * documents at all was submitted through the API; see
         * `RequiredDocuments` for why it reads the wizard's own list.
         */
        $missing = RequiredDocuments::missingFor($application);
        if ($missing->isNotEmpty()) {
            throw ValidationException::withMessages([
                'documents' => ['Upload: '.$missing->pluck('name')->implode(', ').'.'],
            ]);
        }

        /*
         * ── The No. of Storeys is stated (client, 10 November 2026) ──────────
         *
         * Business Operation requires it and three office sheets show it
         * locked; "screen + server", so it is refused here too. After the
         * documents, so a filing missing both hears about the documents
         * first, as it always has. See StoreysRequired for who is asked.
         */
        if (StoreysRequired::missing($application)) {
            throw ValidationException::withMessages(['fee_profile.storeys' => [StoreysRequired::MESSAGE]]);
        }

        /*
         * Last chance to get the declared capital onto the business record.
         *
         * Every autosave already mirrors it, but submit is the moment the
         * numbers stop being editable, and a client that only ever sent its fee
         * profile with the create call would otherwise reach BPLO with the
         * figure on the application and nothing on the business.
         */
        $this->syncLineCapitalization($application);

        $application = $this->workflow->submit($application);

        return response()->json([
            'data' => new ApplicationResource($application->load($this->fullEager)),
        ]);
    }

    /**
     * Copy the capital declared per line on the fee profile onto the business's
     * own `business_lines` rows.
     *
     * Capital used to be asked twice — against each line in Location & Zoning
     * and again in Business & Tax Profile — and the two answers had different
     * destinations: the first became `business_lines.capitalization`, the second
     * fed the calculator. Only one of them was ever assessed, so the register
     * could hold a figure nobody had been charged on. The question is asked once
     * now, on the fee profile, and this is what keeps the business record in step
     * with it rather than a second answer to the same question.
     *
     * Absent and null are both "not declared" and leave the stored figure alone:
     * a renewal is assessed on gross sales and never restates its capital, and a
     * half-filled draft autosaves many times before it holds one. Only a number
     * actually sent overwrites.
     *
     * Lines match on `psic_code_id`, the same key the wizard restores a draft's
     * categories by. A profile line without one is matched by position, which is
     * how `feeProfileToDraft` reads the older saves that predate the key.
     */
    /**
     * Stamp each line of business with the Revenue Code classes that price it.
     *
     * The wizard used to ask the applicant to classify themselves from 273
     * labels, and that was mis-billing rather than mere friction: the business
     * tax keys on the 22 broad classes of Sec. 2J.02 and the mayor's-permit fee
     * on the 117 fine categories of Sec. 3A.03, and one box held one answer, so
     * whichever they picked the other group missed. A carinderia that answered
     * "Carinderia" — the accurate answer — lost its entire ₱9,750 business tax.
     *
     * Done HERE, at the boundary, and not only in the calculator, for two
     * reasons. The filing then records the basis it was assessed on, which is
     * what the officer's review sheet has to show. And the mapping is reference
     * data that can be corrected, so a correction must not silently re-price
     * filings that were already assessed under the old table.
     *
     * FeeCalculator classifies again at assessment. That is not redundant: it
     * is the path for filings written before this existed, and it leaves an
     * existing class alone, so a draft an applicant classified themselves keeps
     * their answer.
     */
    private function classifyFeeProfile(?array $profile): ?array
    {
        if ($profile === null) {
            return null;
        }

        return app(FeeCalculator::class)->classifyProfile($profile);
    }

    private function syncLineCapitalization(Application $application): void
    {
        $profile = $application->fee_profile;
        $profileLines = is_array($profile) && is_array($profile['lines'] ?? null)
            ? array_values($profile['lines'])
            : [];

        if ($profileLines === [] || $application->business === null) {
            return;
        }

        $businessLines = $application->business->lines()->orderBy('id')->get();

        foreach ($profileLines as $index => $line) {
            if (! is_array($line) || ! isset($line['capitalization'])) {
                continue;
            }

            $row = isset($line['psic_code_id'])
                ? $businessLines->firstWhere('psic_code_id', (int) $line['psic_code_id'])
                : ($businessLines[$index] ?? null);

            if ($row === null) {
                continue;
            }

            $row->update(['capitalization' => $line['capitalization']]);
        }
    }

    public function resubmit(Request $request, Application $application): JsonResponse
    {
        $this->authorizeOwner($request, $application);
        if ($application->status !== ApplicationStatus::Returned) {
            throw ValidationException::withMessages(['status' => ['Only returned applications can be resubmitted.']]);
        }

        $this->workflow->resubmit($application);

        return response()->json([
            'data' => new ApplicationResource($application->fresh()->load($this->fullEager)),
        ]);
    }

    /**
     * Correct the fields BPLO returned the filing about, then resubmit.
     *
     * @see App\Support\ReturnTargets for which codes this route serves and why
     *   the section targets ("Line of business", "Uploaded documents") are not
     *   among them.
     */
    public function corrections(Request $request, Application $application): JsonResponse
    {
        $this->authorizeOwner($request, $application);

        if ($application->status !== ApplicationStatus::Returned) {
            throw ValidationException::withMessages([
                'status' => ['Only a returned application can be corrected.'],
            ]);
        }

        /*
         * The officer's tick, from BPLO's assignment. `returnMainForm` writes
         * it there and replaces it on every return, so this is always the
         * CURRENT round's list and never a stale pointer from a previous one.
         */
        $assignment = $application->assignments()
            ->where('department_id', app(WorkflowService::class)->bploDepartmentId())
            ->first();
        $open = ReturnTargets::scalars($assignment?->remarks_target);

        if ($open === []) {
            throw ValidationException::withMessages([
                'fields' => [
                    'This filing was not returned about any single field, so there is nothing to '
                    .'correct here. Open the application to make the changes the remarks ask for.',
                ],
            ]);
        }

        $data = $request->validate([
            'fields' => ['required', 'array', 'min:1'],
            'fields.*' => ['nullable', 'string', 'max:255'],
        ]);

        $sent = $data['fields'];
        $business = $application->business;
        if ($business === null) {
            throw ValidationException::withMessages([
                'fields' => ['This filing has no business record to correct.'],
            ]);
        }

        /*
         * Refused by name. See the note above this method: an ignored field is
         * an applicant told their correction was saved when it was not.
         */
        $notOpen = array_values(array_diff(array_keys($sent), $open));
        if ($notOpen !== []) {
            throw ValidationException::withMessages([
                'fields' => [
                    'These fields were not part of what BPLO asked you to correct: '
                    .implode(', ', $notOpen).'.',
                ],
            ]);
        }

        $this->validateCorrections($sent, $business);

        DB::transaction(function () use ($application, $business, $sent) {
            /*
             * The three records a scalar correction can land on. Resolved once
             * rather than per field, so a filing correcting two address fields
             * saves that row once and cannot half-write it.
             *
             * `owner` is the primary BusinessOwner. Nothing currently maps to
             * it — gender went back to being a section when the enums were
             * split out — but the relation is resolved here so that adding one
             * is a line in ReturnTargets rather than a branch in this method.
             */
            $records = [
                'business' => $business,
                'address' => $business->address,
                'owner' => $business->owners()->where('is_primary', true)->first(),
            ];

            foreach ($sent as $code => $value) {
                $column = ReturnTargets::column($code);
                $relation = ReturnTargets::relation($code);
                $record = $records[$relation] ?? null;
                if ($column === null || $record === null) {
                    /*
                     * A field whose record does not exist — a business filed
                     * before addresses were required, say. Refused rather than
                     * skipped: silently dropping it would tell the applicant
                     * their correction was saved when nothing was written.
                     */
                    throw ValidationException::withMessages([
                        'fields' => ["This filing has nowhere to record {$code}."],
                    ]);
                }

                $clean = $value === null ? null : trim($value);
                // The one field with a stored shape of its own. Applied through
                // the same helper the wizard uses, so both doors agree.
                if ($code === 'form:tin' && $clean !== null && $clean !== '') {
                    $clean = Tin::normalize($clean);
                }

                $before = $record->{$column};
                $record->{$column} = $clean === '' ? null : $clean;

                /*
                 * Recorded even when the value did not move. "The applicant
                 * looked at this and left it as it was" is an answer, and an
                 * officer who asked about a field needs to see that rather than
                 * an empty list that reads as "they ignored me".
                 */
                ApplicationCorrection::create([
                    'application_id' => $application->id,
                    'target' => $code,
                    'old_value' => $before === null ? null : (string) $before,
                    'new_value' => $record->{$column} === null ? null : (string) $record->{$column},
                ]);
            }

            /*
             * ── The sole proprietor's derived pair ──────────────────────
             *
             * Re-derived BEFORE the save, so a correction cannot leave the
             * record holding a value the form would have refused — see the
             * note at the head of this patch. A no-op for every other
             * structure, and a no-op for a sole proprietorship whose
             * citizenship and owner name were not touched.
             */
            if ($business->registration_type === 'sole_proprietorship') {
                $citizenship = trim((string) $business->citizenship);
                if ($citizenship !== '') {
                    $business->capital_participation_filipino =
                        strtolower($citizenship) === 'filipino' ? 100 : 0;
                }

                $primary = $records['owner'];
                if ($primary !== null) {
                    $full = trim(implode(' ', array_filter([
                        trim((string) $primary->given_name),
                        trim((string) $primary->middle_name),
                        trim((string) $primary->surname),
                        trim((string) $primary->suffix),
                    ], fn (string $part) => $part !== '')));
                    if ($full !== '') {
                        $business->president_officer_name = $full;
                    }
                }
            }

            foreach ($records as $record) {
                if ($record !== null && $record->isDirty()) {
                    $record->save();
                }
            }

            Audit::log('application.corrected', $application, [
                'targets' => array_keys($sent),
            ]);

            app(WorkflowService::class)->resubmit($application->fresh());
        });

        return response()->json([
            'data' => new ApplicationResource($application->fresh()->load($this->fullEager)),
        ]);
    }

    /**
     * Each corrected value through the rule the first filing applied to it.
     *
     * Scenario run, 5 October 2026 (owner-apply-new row 36): corrections were
     * trimmed and written as typed, so TIN "abc", e-mail "x" and capital
     * "lots" were stored and the filing went back to BPLO, and "lots" as the
     * capital share answered 500. The rules and the TIN message are
     * BusinessController::validateBusiness's for the same columns, and each
     * field is named as that form names it, so the refusal reads the same on
     * both doors. Keep the two in step.
     *
     * Client, 10 November 2026: the rest of the returnable boxes joined —
     * the registration number (its shape and the other-owner check), the
     * names and their lengths, the three numbers and the website. Before
     * that a correction could store a number or a name the first filing
     * would have refused. The rules are the business form's own objects
     * (BusinessController::REGISTRATION_NUMBER_REGEX and
     * ::registrationNumberUnclaimed, ContactRules), not copies of them.
     *
     * @param  array<string, string|null>  $sent
     */
    private function validateCorrections(array $sent, Business $business): void
    {
        $rules = [
            'form:tin' => ['nullable', 'string', 'max:20', 'regex:/^\d{3}-\d{3}-\d{3}(-\d{3,5})?$/'],
            'form:email' => ['nullable', 'email', 'max:255'],
            'form:capital_investment' => ['nullable', 'numeric', 'min:0', 'max:10000000000'],
            'form:capital_participation' => ['nullable', 'numeric', 'min:0', 'max:100'],
            'form:registration_number' => [
                'nullable', 'string', 'min:4', 'max:100',
                BusinessController::REGISTRATION_NUMBER_REGEX,
                BusinessController::registrationNumberUnclaimed((int) $business->owner_user_id, $business),
            ],
            'form:name' => ['nullable', 'string', 'max:255'],
            'form:trade_name' => ['nullable', 'string', 'max:255'],
            'form:telephone' => ['nullable', 'string', 'max:40', ContactRules::phone(ContactRules::LANDLINE_MESSAGE)],
            'form:mobile_number' => ['nullable', 'string', 'max:40', ContactRules::mobile()],
            'form:website' => ['nullable', 'string', 'max:255', ContactRules::website()],
            'form:president_officer_name' => ['nullable', 'string', 'max:255', ContactRules::personName()],
            'form:citizenship' => ['nullable', 'string', 'max:100'],
            'form:owner_surname' => ['nullable', 'string', 'max:100', ContactRules::personName()],
            'form:owner_given_name' => ['nullable', 'string', 'max:100', ContactRules::personName()],
            'form:owner_middle_name' => ['nullable', 'string', 'max:100', ContactRules::personName()],
            'form:owner_suffix' => ['nullable', 'string', 'max:20', ContactRules::personName()],
            'form:emergency_contact_name' => ['nullable', 'string', 'max:255'],
            'form:emergency_contact_number' => ['nullable', 'string', 'max:40', ContactRules::emergencyNumber()],
        ];
        $names = [
            'form:tin' => 'tin',
            'form:email' => 'address.email',
            'form:capital_investment' => 'capital investment',
            'form:capital_participation' => 'capital participation filipino',
            'form:registration_number' => 'registration number',
            'form:name' => 'business name',
            'form:trade_name' => 'trade name',
            'form:telephone' => 'telephone',
            'form:mobile_number' => 'mobile number',
            'form:website' => 'website',
            'form:president_officer_name' => 'president / officer in charge',
            'form:citizenship' => 'citizenship',
            'form:owner_surname' => 'surname',
            'form:owner_given_name' => 'given name',
            'form:owner_middle_name' => 'middle name',
            'form:owner_suffix' => 'suffix',
            'form:emergency_contact_name' => 'emergency contact person',
            'form:emergency_contact_number' => 'emergency contact number',
        ];

        // The TIN is shaped first, as the business form shapes it before its rule.
        $check = $sent;
        if (is_string($check['form:tin'] ?? null) && trim($check['form:tin']) !== '') {
            $check['form:tin'] = Tin::normalize(trim($check['form:tin']));
        }

        $present = array_intersect_key($rules, $check);
        if ($present === []) {
            return;
        }

        Validator::make(
            ['fields' => $check],
            collect($present)->mapWithKeys(fn ($rule, $code) => ["fields.{$code}" => $rule])->all(),
            [
                'fields.form:tin.regex' => 'Enter a valid TIN: 9 digits, plus a branch code if you have one, like 123-456-789-000.',
                'fields.form:registration_number.min' => 'Enter a valid registration number.',
                'fields.form:registration_number.regex' => 'Enter a valid registration number.',
            ],
            collect($present)->mapWithKeys(fn ($rule, $code) => ["fields.{$code}" => $names[$code]])->all(),
        )->validate();
    }

    public function cancel(Request $request, Application $application): JsonResponse
    {
        $this->authorizeOwner($request, $application);

        /*
         * Cancellable up to and including Pending Payment — before money has
         * changed hands and before any other office has been given work.
         * `ApplicationStatus::allowedNext()` mirrors this list and the two must
         * move together; the enum's docblock says so from the other side.
         *
         * `Returned` joins the list, which is new and is not a widening: a
         * returned filing is one BPLO has handed back, so it is sitting with the
         * applicant unpaid, which is exactly the position `draft` is in. Under
         * the old machine it was excluded only because `returned` then meant
         * "mid-review", which it no longer does.
         */
        $allowed = [
            ApplicationStatus::Draft,
            ApplicationStatus::ForApproval,
            ApplicationStatus::Returned,
            ApplicationStatus::PendingPayment,
        ];
        if (! in_array($application->status, $allowed, true)) {
            throw ValidationException::withMessages(['status' => ['This application can no longer be cancelled.']]);
        }

        // The Occupancy Permit's yearly inspection is the city's, not a
        // filing the owner made, so it is not theirs to withdraw.
        if (AnnualInspection::is($application)) {
            throw ValidationException::withMessages(['status' => ['The yearly inspection can’t be cancelled.']]);
        }

        $this->workflow->transition($application, ApplicationStatus::Cancelled, 'Cancelled by applicant.');

        return response()->json([
            'data' => new ApplicationResource($application->fresh()->load($this->fullEager)),
        ]);
    }

    /**
     * End the application (permission `application.reject` on the route).
     *
     * The office boundary applies to the strongest decision in the flow as much
     * as to reading it. `application.reject` is BPLO and the super admin today,
     * both of whom read every office, so this changes no behaviour — it stops
     * the check being the one thing that has to be remembered if the permission
     * is ever widened.
     */
    public function reject(Request $request, Application $application): JsonResponse
    {
        $this->authorizeView($request, $application);

        $data = $request->validate([
            'reason' => ['required', 'string', 'max:1000'],
        ], [
            'reason.required' => 'A rejection reason is required.',
        ]);

        if ($application->isDecided()) {
            throw ValidationException::withMessages(['status' => ['This application is already decided.']]);
        }

        $this->workflow->rejectApplication($application, $data['reason']);

        return response()->json([
            'data' => new ApplicationResource($application->fresh()->load($this->fullEager)),
        ]);
    }

    public function timeline(Request $request, Application $application): JsonResponse
    {
        $this->authorizeView($request, $application);

        // The filing's own moves; `statusHistory` is scoped to them.
        $rows = $application->statusHistory()->with('changedBy:id,name')->get();

        return response()->json([
            'data' => StatusHistoryResource::collection($rows),
        ]);
    }

    /**
     * Remove one uploaded requirement (tester checklist item 47).
     *
     * The wizard could replace a file but never take one back, so a document
     * attached to the wrong requirement stayed attached. Only the applicant
     * may remove one, only while the application is still theirs to edit, and
     * the stored file goes with the row — a "removed" document that still sits
     * on disk is not removed.
     */
    public function destroyDocument(Request $request, Application $application, ApplicationDocument $document): JsonResponse
    {
        $this->authorizeOwner($request, $application);
        abort_unless($document->application_id === $application->id, 404, 'That document is not part of this application.');
        abort_unless(
            in_array($application->status, [ApplicationStatus::Draft, ApplicationStatus::Returned], true),
            422,
            'Documents can only be removed while the application is a draft or has been returned to you.'
        );

        // The row itself goes into the audit log (Audit Log 1): once deleted,
        // the file name, requirement and upload date exist nowhere else.
        Audit::removed('document.removed', $document);

        if ($document->stored_path && Storage::disk('local')->exists($document->stored_path)) {
            Storage::disk('local')->delete($document->stored_path);
        }
        $document->delete();

        return response()->json(['data' => ['id' => $document->id]]);
    }

    /**
     * Throw a draft away.
     *
     * ── Why this is not `cancel` ────────────────────────────────────────────
     *
     * `cancel()` above moves a filing to `Cancelled`, which is correct for one
     * an office has already seen: the LGU was asked for something and the
     * record of the asking, and of the withdrawal, both belong in the register.
     * A DRAFT was never submitted. No office saw it, no fee was assessed, no
     * assignment was raised — so leaving a `Cancelled` row behind puts a filing
     * in the applicant's history that never existed as a filing, and the Drafts
     * page then reads as a list of abandoned attempts rather than work in
     * progress. The client asked for delete, and delete is the honest verb.
     *
     * ── Draft only, and `Returned` deliberately excluded ────────────────────
     *
     * `destroyDocument()` accepts `Draft` OR `Returned`, and this does not.
     * Removing one attachment from a returned filing is editing it, which is
     * the whole point of a return; removing the FILING would erase the record
     * of BPLO's decision to send it back, along with the remarks the applicant
     * is supposed to be acting on. A returned filing gets `cancel`.
     *
     * ── Soft, so it is recoverable ──────────────────────────────────────────
     *
     * `Application` already uses `SoftDeletes` and the column has been there
     * since before this endpoint — nothing had ever written it (measured: 0
     * trashed rows). Eloquent's global scope hides the row from every reader,
     * and the ~20 raw `DB::table('applications')` queries in the analytics
     * already carry `whereNull('deleted_at')`, so the figures do not count a
     * deleted draft either. That was checked rather than assumed.
     *
     * The documents and their blobs are left alone. A soft delete that also
     * unlinked the files would be recoverable in name only — the row would come
     * back pointing at storage that no longer exists. The cost is that an
     * abandoned draft's uploads keep their disk space; the alternative is a
     * restore that silently loses the applicant's papers.
     */
    public function destroy(Request $request, Application $application): JsonResponse
    {
        $this->authorizeOwner($request, $application);

        abort_unless(
            $application->status === ApplicationStatus::Draft,
            422,
            'Only a draft can be deleted. A filing you have already submitted can be cancelled instead.'
        );

        // Logged BEFORE the delete, so the audit row is written while the thing
        // it describes is still there to be described.
        //
        // With the whole draft copied in (Audit Log 1) — its permit types and
        // the documents it held — because a soft-deleted draft is hidden from
        // every reader, and "what was in it" should not need a database shell.
        Audit::removed('application.draft_deleted', $application, [
            'application_type' => $application->application_type?->value,
            'business_id' => $application->business_id,
        ], with: ['permitTypes', 'documents']);

        $application->delete();

        return response()->json(['data' => ['id' => $application->id]]);
    }

    // --- authorization helpers ----------------------------------------------
    private function authorizeOwner(Request $request, Application $application): void
    {
        abort_unless(
            $application->applicant_user_id === $request->user()->id,
            403,
            'This application is not yours.'
        );
    }

    /** Owner, an office routed this filing, or BPLO/admin. See ApplicationVisibility. */
    private function authorizeView(Request $request, Application $application): void
    {
        ApplicationVisibility::authorize(
            $request->user(),
            $application,
            'You may not view this application.'
        );
    }

    /**
     * The paper form's "Amendment from:" checkboxes, as request keys.
     *
     * `amendment_other` is both the fourth tick and its "(specify)" text: the
     * form has no way to tick Others without naming the other, so the text
     * standing alone as the flag is the form's own rule, not a shortcut.
     */
    private const AMENDMENT_INPUTS = [
        'amendment_ownership', 'amendment_location', 'amendment_nature', 'amendment_other',
        /*
         * A3 belongs in this list as well as in the rules. `update()` keys the
         * whole section-A write on one of these being present, so a payload
         * carrying only From/To — which is exactly what changing the structure
         * and nothing else sends — would otherwise validate cleanly and then be
         * dropped without a write.
         */
        'amendment_from_registration_type', 'amendment_to_registration_type',
    ];

    /** @return array<string, array<int, string>> */
    private function amendmentRules(): array
    {
        return [
            'amendment_ownership' => ['sometimes', 'boolean'],
            'amendment_location' => ['sometimes', 'boolean'],
            'amendment_nature' => ['sometimes', 'boolean'],
            // The column is a plain string; 255 is where it truncates, and a
            // silently truncated answer is worse than a rejected one.
            'amendment_other' => ['sometimes', 'nullable', 'string', 'max:255'],
            /*
             * Section A3, From/To. Constrained to the four structures the paper
             * form prints rather than left free text: the same four are the
             * only values `businesses.registration_type` ever holds, and a
             * fifth spelling arriving here would be a value no other reader in
             * the system knows how to render.
             */
            'amendment_from_registration_type' => [
                'sometimes', 'nullable', 'in:sole_proprietorship,partnership,corporation,cooperative',
            ],
            'amendment_to_registration_type' => [
                'sometimes', 'nullable', 'in:sole_proprietorship,partnership,corporation,cooperative',
            ],
        ];
    }

    /**
     * Every prior permit this filing names, de-duplicated, primary first.
     *
     * One list from two request shapes. `prior_permit_id` is what the old
     * single-select dialog sent and what an existing draft still carries;
     * `prior_permit_ids` is what the multi-select sends. A caller may send
     * either or both, and the primary is whichever the caller named as such —
     * falling back to the first of the set, so a renewal that ticks three
     * permits and names no primary still keys its chain on one of them rather
     * than on null.
     *
     * @param  array<string, mixed>  $data
     * @return array<int, int>
     */
    private function priorPermitIds(array $data): array
    {
        $ids = array_map('intval', (array) ($data['prior_permit_ids'] ?? []));

        if (! empty($data['prior_permit_id'])) {
            // Primary first, and only once however the caller sent it.
            array_unshift($ids, (int) $data['prior_permit_id']);
        }

        return array_values(array_unique(array_filter($ids)));
    }

    /**
     * The four amendment answers plus the derived `has_amendments`.
     *
     * Derived and never accepted from the caller: it is the OR of the other
     * four, and a client able to set it independently could file an amendment
     * that claims to amend something while naming nothing — which is precisely
     * the state the submit gate above exists to refuse.
     *
     * A filing that is not an amendment is written back to all-false rather
     * than left alone, so that switching a draft's type (or a caller sending
     * the fields on a `new` filing) cannot leave amendment flags on a filing
     * whose form never asked the question.
     *
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    private function amendmentAttributes(array $data, ?string $applicationType): array
    {
        /*
         * ── Renewals stopped asking section A on 9 September 2026 ────────────
         *
         * They did ask it, and the reason was good: MCG-BPLO-FO-002 v2.0 opens
         * with A1 "Do you have any changes or amendments in the previous
         * business registration?", A2 and A3 are its follow-ups, and a renewal
         * with nowhere to record a change of ownership meant BPLO renewing a
         * sole proprietorship that had become a corporation.
         *
         * The client removed it: *"REMOVE THE AMENDMENT PART on the BPLO
         * renewal part. We don't need that anymore."* Their model of a renewal
         * is the application process over again — the applicant walks the same
         * steps and edits whatever has changed as they go — so the question is
         * answered by the form itself rather than by a checklist in front of
         * it. A renewal that changes its ownership now says so on Business
         * Information, in the same field a new application uses, and BPLO reads
         * one answer instead of two that can disagree.
         *
         * So a renewal zeroes exactly as `new` does. The columns are NOT
         * dropped and the Amendment filing type still writes them — that type
         * is being dealt with separately, and deleting the storage under a live
         * feature to tidy up a different one is how the tidy-up becomes the
         * outage.
         */
        if ($applicationType !== ApplicationType::Amendment->value) {
            return [
                'has_amendments' => false,
                'amendment_ownership' => false,
                'amendment_location' => false,
                'amendment_nature' => false,
                'amendment_other' => null,
                'amendment_from_registration_type' => null,
                'amendment_to_registration_type' => null,
            ];
        }

        $ownership = (bool) ($data['amendment_ownership'] ?? false);
        $location = (bool) ($data['amendment_location'] ?? false);
        $nature = (bool) ($data['amendment_nature'] ?? false);
        $other = trim((string) ($data['amendment_other'] ?? ''));
        $hasAmendments = $ownership || $location || $nature || $other !== '';

        /*
         * A3 is only meaningful under a Yes at A1. Written back to null rather
         * than left alone when A1 is No, so an applicant who picked a structure
         * and then changed their answer to "nothing has changed" does not file
         * a renewal that still claims to convert them to a corporation.
         */
        $from = $hasAmendments ? ($data['amendment_from_registration_type'] ?? null) : null;
        $to = $hasAmendments ? ($data['amendment_to_registration_type'] ?? null) : null;

        return [
            'has_amendments' => $hasAmendments,
            'amendment_ownership' => $ownership,
            'amendment_location' => $location,
            'amendment_nature' => $nature,
            'amendment_other' => $other === '' ? null : $other,
            'amendment_from_registration_type' => $from,
            'amendment_to_registration_type' => $to,
        ];
    }

    /** Trimmed title, or null so readers fall back to the business name. */
    private function cleanTitle(?string $title): ?string
    {
        $trimmed = trim((string) $title);

        return $trimmed === '' ? null : $trimmed;
    }

    /**
     * Fee-profile facts the revenue-code calculator consumes
     * (docs/revenue-code-extract.md Appendix B; database/data/revenue_code/SCHEMA.md).
     *
     * Everything stays optional because drafts autosave half-typed: what the
     * rules enforce is that whatever IS present is a sane number. Negatives,
     * words in money fields, and amounts past the sanity ceiling are rejected
     * here as well as in the wizard (tester checklist item 39) — the browser
     * is not the only way into this endpoint.
     */
    private function feeProfileRules(Request $request): array
    {
        // Peso amounts: 10 billion is far beyond any Malabon filing and still
        // clear of the decimal(14,2) columns the assessment lands in.
        $money = ['nullable', 'numeric', 'min:0', 'max:10000000000'];
        $count = ['nullable', 'integer', 'min:0', 'max:100000'];

        /*
         * A ceiling on the whole object, not just on the keys named below.
         *
         * The rules cover the fields the calculator reads, but `fee_profile`
         * itself is stored verbatim as JSON, so anything else the caller sends
         * is kept unchallenged — a sixty-level nested array came back 201. The
         * office-form endpoint already caps its opaque payload at 16 KB; this is
         * the same guard on the other opaque payload.
         */
        $boundedProfile = function (string $attribute, mixed $value, callable $fail) {
            if (is_array($value) && strlen((string) json_encode($value)) > 16384) {
                $fail('The fee details are too large (max 16KB).');
            }
        };

        /*
         * The male/female split has to be arithmetically possible against the
         * headcount it divides. Reads both halves off the request rather than
         * the one value it was handed, so the sum is what is checked.
         */
        $splitFitsTotal = function (string $attribute, mixed $value, callable $fail) use ($request) {
            $total = $request->input('fee_profile.employees');
            if (! is_numeric($total)) {
                return;
            }
            $male = $request->input('fee_profile.male_employees');
            $female = $request->input('fee_profile.female_employees');
            $declared = (is_numeric($male) ? (int) $male : 0) + (is_numeric($female) ? (int) $female : 0);
            if ($declared > (int) $total) {
                $fail('Male and female employees together can’t be more than your total number of employees.');
            }
        };

        return [
            'fee_profile' => ['sometimes', 'nullable', 'array', $boundedProfile],
            'fee_profile.lines' => ['sometimes', 'array', 'max:200'],
            // Ties a line back to the PSIC selection so reopened drafts restore.
            'fee_profile.lines.*.psic_code_id' => ['nullable', 'integer'],
            /*
             * NULLABLE since 16 September 2026, where it was required.
             *
             * The tax class is derived from psic_code_id server-side — see
             * FeeCalculator::classify — so demanding it here would reject the
             * very payload the wizard now sends. It is still ACCEPTED, for
             * 00000 "Other (not listed)", which no industrial code can
             * classify, and for drafts saved while the question was asked.
             */
            'fee_profile.lines.*.category' => ['nullable', 'string', 'max:80'],
            // Sec. 2J.02(c): the applicant's own declaration that they deal
            // mainly in essential commodities, which halves the rate.
            'fee_profile.lines.*.essentials' => ['nullable', 'boolean'],
            'fee_profile.lines.*.gross_sales' => $money,
            'fee_profile.lines.*.capitalization' => $money,
            'fee_profile.gross_sales' => $money,
            'fee_profile.capitalization' => $money,
            'fee_profile.floor_area_sqm' => ['nullable', 'numeric', 'min:0', 'max:1000000'],
            /*
             * "Signboard area (sq. m.)", asked under "Has a signboard or
             * billboard" since 14 December 2026 (manuscript TC013). It is the
             * basis `permit.sign_billboard` prices at ₱25 per sq. m. or
             * fraction (Sec. 3Z.01(1)). Without a rule here the key was not
             * merely unchecked but DROPPED — only validated keys are stored —
             * so the tick could never reach a fee. Bounded as the business
             * area is; nullable like it, because drafts autosave half-typed and
             * the wizard is what requires it once the box is ticked.
             */
            'fee_profile.sign_billboard_sqm' => ['nullable', 'numeric', 'min:0', 'max:1000000'],
            'fee_profile.employees' => $count,
            // Unified form asks how many of those live in the city — which can
            // never be more than the headcount it is a subset of.
            'fee_profile.employees_in_lgu' => [
                ...$count,
                function (string $attribute, mixed $value, callable $fail) use ($request) {
                    $total = $request->input('fee_profile.employees');
                    if (is_numeric($total) && is_numeric($value) && (int) $value > (int) $total) {
                        $fail('Employees residing in Malabon can’t be more than your total number of employees.');
                    }
                },
            ],
            /*
             * BPLO item B2 (new form) / B3 (renewal), and CENRO's "MALE:
             * FEMALE:" box — the split inside the headcount above.
             *
             * It lives on the fee profile rather than on the business record
             * because the total it divides lives here, and because all three
             * papers print the split and the total as ONE item in one box. The
             * `businesses.male_employees` / `female_employees` columns exist, but
             * so do `businesses.total_employees` and `employees_within_lgu`, and
             * nothing in this application has ever written any of the four. The
             * cross-check below is the concrete reason not to separate them: it
             * can only be made while all three numbers are in the same request.
             *
             * "Cannot exceed the total", not "must equal it". Drafts autosave
             * half-typed, so an equality rule would 422 an applicant who has
             * entered the male count and not yet reached the female one — and
             * that failed save is silent, because it happens on a debounce
             * nobody asked for. What this does catch is the contradiction an
             * officer would otherwise have to reconcile at the counter.
             */
            'fee_profile.male_employees' => [...$count, $splitFitsTotal],
            // Attached to BOTH halves, not just the second. A closure rule only
            // runs for an attribute the request actually carries, so hanging the
            // check on `female_employees` alone would let a lone male count of
            // 10 against a total of 5 through untested.
            'fee_profile.female_employees' => [...$count, $splitFitsTotal],
            'fee_profile.tax_incentive_grantor' => ['nullable', 'string', 'max:120'],
            /*
             * Business Operation's "No. of Storeys", asked again and required
             * in the wizard since 10 November 2026 (client: "ask once, lock
             * everywhere") — the CPDD, BFP and OBO sheets show it locked. A
             * building has at least one storey, so zero is refused (it was
             * min:0). Nullable like every key here, because drafts autosave
             * half-typed; the wizard is what holds a filing without it.
             */
            'fee_profile.storeys' => ['nullable', 'integer', 'min:1', 'max:200'],
            'fee_profile.doors' => $count,
            'fee_profile.rooms' => $count,
            'fee_profile.beds' => $count,
            'fee_profile.stall_count' => $count,
            'fee_profile.delivery_vehicles_motorized' => $count,
            'fee_profile.delivery_vehicles_other' => $count,
            'fee_profile.construction_cost' => $money,
            'fee_profile.business_structure' => ['nullable', 'in:sole_proprietorship,partnership,corporation,cooperative'],
            'fee_profile.goods_class' => ['nullable', 'in:flammables,chemicals,dry_goods,perishables'],
            'fee_profile.office_location' => ['nullable', 'in:within,outside'],
            'fee_profile.warehouse_location' => ['nullable', 'in:within,outside'],
            'fee_profile.factory_location' => ['nullable', 'in:within,outside'],
            'fee_profile.property_use' => ['nullable', 'in:residential,non_residential'],
            'fee_profile.building_type' => ['nullable', 'string', 'max:40'],
            'fee_profile.occupancy_group' => ['nullable', 'string', 'max:20'],
            'fee_profile.flags' => ['sometimes', 'array'],
            'fee_profile.flags.*' => ['string', 'max:60'],
        ];
    }
}
