<?php

use App\Http\Controllers\Api\Admin\AuditLogController;
use App\Http\Controllers\Api\Admin\BusinessStatusController;
use App\Http\Controllers\Api\Admin\LegacyImportController;
use App\Http\Controllers\Api\Admin\OicAssignmentController;
use App\Http\Controllers\Api\Admin\PaymentGatewayController;
use App\Http\Controllers\Api\Admin\UserController;
use App\Http\Controllers\Api\AmendmentController;
use App\Http\Controllers\Api\AnalyticsController;
use App\Http\Controllers\Api\ApplicationController;
use App\Http\Controllers\Api\ApplicationFormPdfController;
use App\Http\Controllers\Api\AssignmentController;
use App\Http\Controllers\Api\BusinessController;
use App\Http\Controllers\Api\ChatbotController;
use App\Http\Controllers\Api\ClearanceController;
use App\Http\Controllers\Api\CustomReportController;
use App\Http\Controllers\Api\DocumentController;
use App\Http\Controllers\Api\DraftController;
use App\Http\Controllers\Api\InspectionController;
use App\Http\Controllers\Api\InspectorController;
use App\Http\Controllers\Api\LegacyClaimController;
use App\Http\Controllers\Api\MessageController;
use App\Http\Controllers\Api\MlController;
use App\Http\Controllers\Api\NotificationController;
use App\Http\Controllers\Api\OfficeFormController;
use App\Http\Controllers\Api\OfficerRequestController;
use App\Http\Controllers\Api\OfficeSignatoryController;
use App\Http\Controllers\Api\OrRecordController;
use App\Http\Controllers\Api\OwnerProfileController;
use App\Http\Controllers\Api\PaymentController;
use App\Http\Controllers\Api\PaymentProofController;
use App\Http\Controllers\Api\PermitController;
use App\Http\Controllers\Api\PriorPermitController;
use App\Http\Controllers\Api\ReferenceController;
use App\Http\Controllers\Api\ReportController;
use App\Http\Controllers\Api\ReturnHistoryController;
use App\Http\Controllers\Api\VerifyController;
use Illuminate\Support\Facades\Route;

/*
 * BizTrack workflow REST surface (mounted at /api/v1 — see bootstrap/app.php).
 * Auth: auth:sanctum + permission:{name}. The public verify route is OUTSIDE
 * the auth group. Responses: { data, meta? }.
 */

// --- PUBLIC ------------------------------------------------------------------
Route::get('verify/{permit_number}', [VerifyController::class, 'show']);

/*
 * --- Authenticated -----------------------------------------------------------
 *
 * ---- `unrestricted`, and why it is on the whole file --------------------
 *
 * "Bawal nya na maccess ang iba pa sa system, kundi messages part na lang at
 * pag view ng notif" [client, 30 September 2026]. A blacklisted owner
 * reaches their messages and their notices; everything else refuses them until
 * the finding is settled. A suspended business no longer bars its owner's
 * account (Ken, 5 October 2026); it holds only its own filings — see
 * `AccountRestriction`.
 *
 * Attached here and lifted OFF the two that stay open, rather than added to
 * each group that closes. The instruction is an allow-list - two screens - so
 * the code is an allow-list too, and the default is the safe one: a route
 * added next month is barred until somebody decides it should not be, instead
 * of being open until somebody remembers to bar it.
 *
 * It costs officers nothing. AccountRestriction::for() answers null for any
 * account without `business.manage_own`, so an officer never runs the query.
 */
Route::middleware(['auth:sanctum', 'unrestricted'])->group(function () {

    // Reference lookups (auth only; power the wizard)
    Route::prefix('reference')->group(function () {
        Route::get('barangays', [ReferenceController::class, 'barangays']);
        Route::get('psic-codes', [ReferenceController::class, 'psicCodes']);
        Route::get('departments', [ReferenceController::class, 'departments']);
        Route::get('document-types', [ReferenceController::class, 'documentTypes']);
        Route::get('permit-types', [ReferenceController::class, 'permitTypes']);
        /*
         * The amendment form's field list. Reference data because it is the
         * same for every business — see the controller for why it stopped
         * travelling with the per-filing values.
         */
        Route::get('amendable-fields', [ReferenceController::class, 'amendableFields']);
        // The three Edit-mode groups (client, 19 October 2026) — OfficerEditRules.
        Route::get('officer-edit-rules', [ReferenceController::class, 'officerEditRules']);
    });

    // Businesses (owner: business.manage_own)
    Route::middleware('permission:business.manage_own')->group(function () {
        Route::get('businesses', [BusinessController::class, 'index']);
        Route::post('businesses', [BusinessController::class, 'store']);
        Route::put('businesses/{business}', [BusinessController::class, 'update']);

        /*
         * ── Answers saved before they can be a draft ──────────────────
         *
         * The wizard cannot create a draft until the API will accept a
         * business, which is not until its third step — so two steps of
         * typing lived only in the tab. These hold that typing.
         *
         * Same permission as the three above, because it is the same
         * people filling in the same form one step earlier. Every action
         * is scoped to the caller's own user id inside the controller,
         * with no id in the path: a request cannot name somebody else's
         * row, so there is no ownership check to forget.
         */
        Route::get('wizard-drafts', [DraftController::class, 'index']);
        Route::post('wizard-drafts', [DraftController::class, 'store']);
        Route::get('wizard-drafts/{wizardDraft}', [DraftController::class, 'show']);
        Route::put('wizard-drafts/{wizardDraft}', [DraftController::class, 'update']);
        Route::delete('wizard-drafts/{wizardDraft}', [DraftController::class, 'destroy']);
        // Claim businesses the old register holds under this owner's name
        // (legacy import; see LegacyClaim). Same check as the sign-up field.
        Route::post('businesses/claim', [LegacyClaimController::class, 'store']);
    });
    // Show allowed for owner OR officer with application.view_all (checked in controller)
    Route::get('businesses/{business}', [BusinessController::class, 'show']);
    // Renewal/amendment prefill (owner only, enforced in controller)
    Route::middleware('permission:business.manage_own')
        ->get('businesses/{business}/prefill', [BusinessController::class, 'prefill']);

    // Applications — list/show/timeline (owner or view_all, enforced in controller)
    Route::get('applications', [ApplicationController::class, 'index']);
    Route::get('applications/{application}', [ApplicationController::class, 'show']);
    Route::get('applications/{application}/timeline', [ApplicationController::class, 'timeline']);
    // Every return, kept after it is complied (owner, the returning office, BPLO).
    Route::get('applications/{application}/returns', [ReturnHistoryController::class, 'index']);

    // Per-office application forms (UI prototype Parts 4-7)
    Route::get('applications/{application}/office-forms', [OfficeFormController::class, 'index']);
    /*
     * The filing printed on the office's own paper form (client, 19 October
     * 2026) — the Business Permit application, and one office's sheet. Read
     * only; reviewing officers only, office-scoped, checked in the controller.
     */
    Route::get('applications/{application}/form-pdf', [ApplicationFormPdfController::class, 'businessPermit']);
    Route::get(
        'applications/{application}/office-forms/{permitTypeCode}/pdf',
        [ApplicationFormPdfController::class, 'officeSheet'],
    );
    // Write allowed for the owner (answers) OR a reviewing officer (issuance
    // dates only) — which keys each may set is enforced in the controller.
    Route::put('applications/{application}/office-forms/{permitTypeCode}', [OfficeFormController::class, 'upsert']);
    /*
     * The zoning sheet's CHECKLIST OF REQUIREMENTS (MCG-CPDD-FO-003 v1.2).
     *
     * Owner-only, checked in the controller alongside the same "may this sheet
     * still be written" test the answers use — the documents are part of the
     * sheet, not a separate filing, so they close when it does. Under the same
     * `application.create` group as the clearance stage for the reason stated
     * there: these are all one decision about what this filing is asking for.
     */
    /*
     * Section X, blank, for the applicant to take to a notary. Outside the
     * write group on purpose: it is a read, and CPDD holding the notarised scan
     * has an obvious reason to want the blank it was made from.
     */
    Route::get(
        'applications/{application}/office-forms/{permitTypeCode}/declaration',
        [OfficeFormController::class, 'declarationTemplate'],
    );
    Route::middleware('permission:application.create')->group(function () {
        Route::post(
            'applications/{application}/office-forms/{permitTypeCode}/requirements/{documentCode}',
            [OfficeFormController::class, 'storeRequirement'],
        );
        Route::delete(
            'applications/{application}/office-forms/{permitTypeCode}/requirements/{documentCode}',
            [OfficeFormController::class, 'destroyRequirement'],
        );
    });

    // Application create/edit + owner state changes (application.create)
    Route::middleware('permission:application.create')->group(function () {
        Route::post('applications', [ApplicationController::class, 'store']);
        Route::put('applications/{application}', [ApplicationController::class, 'update']);
        // Filing waits for a confirmed address, while mail is on [Register 1].
        Route::post('applications/{application}/submit', [ApplicationController::class, 'submit'])
            ->middleware('email.confirmed');
        Route::post('applications/{application}/resubmit', [ApplicationController::class, 'resubmit']);
        /*
         * The narrow door for a returned filing: write only the fields BPLO
         * ticked, record what changed, resubmit. Beside `resubmit` because it
         * ends in one — see ApplicationController::corrections.
         */
        Route::post('applications/{application}/corrections', [ApplicationController::class, 'corrections']);
        Route::post('applications/{application}/cancel', [ApplicationController::class, 'cancel']);
        /*
         * Throw a DRAFT away. Distinct from `cancel` above, which is the right
         * verb for a filing an office has already seen — see the controller.
         */
        Route::delete('applications/{application}', [ApplicationController::class, 'destroy']);
        // Which permit a renewal/amendment is for (checklist item 50).
        Route::get('applications/{application}/prior-permit', [PriorPermitController::class, 'show']);
        Route::put('applications/{application}/prior-permit', [PriorPermitController::class, 'update']);
        /*
         * What an amendment asks to change. Owner-only throughout, checked in
         * the controller — the read included, because which of their own
         * details a business wants changed is not something an office needs
         * before the filing is submitted to it.
         */
        Route::get('applications/{application}/amendments', [AmendmentController::class, 'index']);
        Route::post('applications/{application}/amendments', [AmendmentController::class, 'store']);
        Route::delete(
            'applications/{application}/amendments/{field}',
            [AmendmentController::class, 'destroy']
        );
    });

    /*
     * The LGU clearance stage (docs/clearances-after-payment.md).
     *
     * Owner-only throughout, checked in the controller — the read included,
     * because which clearances a business asks for is the applicant's own
     * decision and not something an office needs the chooser to see.
     *
     * On `application.create`: both writes are the same decision about what
     * this filing is asking for. There were four until 4 October 2026, when
     * the client had the held-copy route removed — *"IT IS NOT POSSIBLE FOR
     * THE USER TO SUBMIT A COPY OF AN OTHER PERMIT"* — and applying is the
     * only way a clearance starts now.
     */
    Route::middleware('permission:application.create')->group(function () {
        Route::get('applications/{application}/clearances', [ClearanceController::class, 'index']);
        Route::post('applications/{application}/clearances/{code}/apply', [ClearanceController::class, 'apply']);
        Route::delete('applications/{application}/clearances/{code}/apply', [ClearanceController::class, 'unapply']);
    });

    // Documents
    Route::middleware('permission:document.upload_own')->group(function () {
        Route::post('applications/{application}/documents', [DocumentController::class, 'store']);
        // Take an attachment back off a draft (owner only, checked in controller).
        Route::delete('applications/{application}/documents/{document}', [ApplicationController::class, 'destroyDocument']);
    });
    Route::get('documents/{document}/download', [DocumentController::class, 'download']);

    /*
     * Machine-learning features (ML subject, December 2026). The PSIC
     * assistant answers as the applicant types, so it is throttled per user;
     * keeping a flagged file is the applicant's own decision on their own
     * upload, checked in the controller.
     */
    Route::get('psic-suggestions', [MlController::class, 'psicSuggestions'])->middleware('throttle:90,1');
    Route::post('documents/{document}/keep', [MlController::class, 'keepDocument'])
        ->middleware('permission:document.upload_own');

    /*
     * Messaging (per-application thread; participant check in controller).
     *
     * `withoutMiddleware('unrestricted')`: this is one of the two things a
     * barred account may still do, and it is the one the refusal everywhere
     * else points AT. Locking it would leave an owner told to message the
     * BPLO and refused when they tried - the dead end the restriction modal
     * was built to close.
     */
    Route::middleware('permission:message.participate')
        ->withoutMiddleware('unrestricted')
        ->group(function () {
            // Inbox for the dedicated Messages page: one row per conversation.
            Route::get('message-threads', [MessageController::class, 'threads']);
            Route::get('applications/{application}/messages', [MessageController::class, 'index']);
            Route::post('applications/{application}/messages', [MessageController::class, 'store']);
            /*
             * A question with no filing behind it, addressed to BPLO.
             *
             * No `{user}` means "mine", which is what an applicant always sends —
             * someone who has registered no business has no application id to put
             * in a path, and telling them to "contact the City BPLO" while giving
             * them no way to do it is what this fixes. BPLO names the person whose
             * enquiry it is opening; the office check is in the controller, so the
             * two-segment form is not a way in for anybody else.
             */
            Route::get('general-messages/{user?}', [MessageController::class, 'generalIndex']);
            Route::post('general-messages/{user?}', [MessageController::class, 'generalStore']);
            Route::get('message-attachments/{attachment}/download', [MessageController::class, 'downloadAttachment']);
        });

    /*
     * ── The office's line to the System Administrator ─────────────────────
     *
     * Outside `message.participate`, and deliberately: the super admin does
     * not hold that permission (it would hand them every filing conversation
     * in the city, which is not what this screen is for) and the officer at
     * the other end has to be able to write whatever else they may do.
     *
     * Both sides go through the same two endpoints. Who may open which
     * conversation is decided in the controller — the officer it belongs to,
     * or whoever holds `user.manage` — because the rule depends on the row
     * rather than on the route.
     */
    Route::get('admin-messages/{user?}', [MessageController::class, 'adminIndex']);
    Route::post('admin-messages/{user?}', [MessageController::class, 'adminStore']);

    // Officer requests ("Other Requirements")
    Route::get('requests', [OfficerRequestController::class, 'index']);
    /*
     * The office's reference file — a blank form or template attached when the
     * requirement was raised.
     *
     * Outside both permission groups below on purpose: the two people who need
     * it are the APPLICANT, who holds neither `request.create` nor any office
     * permission, and the office that raised it. Which of them is asking is
     * decided inside the controller by ApplicationVisibility, the same check
     * that guards reading the requirement itself.
     */
    Route::get('requests/{officerRequest}/reference', [OfficerRequestController::class, 'reference']);
    Route::middleware('permission:request.create')->group(function () {
        Route::post('applications/{application}/requests', [OfficerRequestController::class, 'store']);
        Route::post('requests/{officerRequest}/close', [OfficerRequestController::class, 'close']);
    });
    Route::middleware('permission:request.respond')
        ->post('requests/{officerRequest}/respond', [OfficerRequestController::class, 'respond']);
    // The TIN / DENR requirement's own field (client, 5 October 2026).
    Route::middleware('permission:request.respond')
        ->post('requests/{officerRequest}/answer', [OfficerRequestController::class, 'answer']);

    // Payments (owner: payment.make)
    Route::middleware('permission:payment.make')->group(function () {
        Route::get('applications/{application}/fee', [PaymentController::class, 'fee']);
        /*
         * What the filing WOULD be billed, computed and discarded. POST because
         * it carries the profile being typed, not because it writes anything —
         * see the note on the action for why `GET /fee` cannot serve this.
         */
        Route::post('applications/{application}/fee-preview', [PaymentController::class, 'feePreview']);
        Route::post('applications/{application}/pay', [PaymentController::class, 'pay']);
        // Mode, methods on offer, and any online payment still in flight.
        Route::get('applications/{application}/payment-options', [PaymentController::class, 'options']);
        Route::get('payments', [PaymentController::class, 'index']);
        // The waiting screen polls this; it reads our own record only.
        Route::get('payments/{payment}', [PaymentController::class, 'show'])->whereNumber('payment');
        /*
         * "Check payment status": one query to KwikPay. Throttled, because each
         * press is a request to a third party that IP-checks and may rate
         * limit the whole merchant account, not just this owner.
         */
        Route::post('payments/{payment}/check', [PaymentController::class, 'check'])
            ->whereNumber('payment')
            ->middleware('throttle:10,1');
        // "Pay a different way". Its own per-application limit is in the action.
        Route::post('payments/{payment}/abandon', [PaymentController::class, 'abandon'])
            ->whereNumber('payment')
            ->middleware('throttle:10,1');
        /*
         * Proof of a payment made at the counter: the OR number and date paid,
         * a photo of the receipt, or both (thesis panel, matrix item 4). It
         * marks nothing paid; BPLO's Mark as paid reads it.
         */
        Route::post('applications/{application}/payment-proofs', [PaymentProofController::class, 'store']);
    });
    // Receipt PDF (owner-of or officer, enforced in controller)
    Route::get('payments/{payment}/receipt', [PaymentController::class, 'receipt']);
    /*
     * The proof waiting on BPLO, and its photo. Read by the owner AND by BPLO
     * and the super admin, who hold no `payment.make`, so outside that group;
     * PaymentProofController::mayRead is the gate.
     */
    Route::get('applications/{application}/payment-proof', [PaymentProofController::class, 'pending']);
    // The owner's newest proof, waiting or rejected with its reason, for the Pay page.
    Route::get('applications/{application}/payment-proof/latest', [PaymentProofController::class, 'latest']);
    Route::get('payment-proofs/{paymentProof}/file', [PaymentProofController::class, 'file']);
    /*
     * BPLO rejects the owner's receipt, with a reason (Ken, 3 November 2026).
     * Outside every permission group for the reason Mark as paid is: only the
     * officer holding the filing may, and everyone else — the super admin
     * included — hears that one sentence (PaymentController::authorizeCaseHolder).
     */
    Route::post('payment-proofs/{paymentProof}/reject', [PaymentProofController::class, 'reject']);
    /*
     * OR Records (thesis panel, matrix item 5): every payment carrying an
     * Official Receipt, searchable. BPLO and the super admin — the two
     * holders of `application.view_any_office` — and nobody else; the rail
     * entry and the web route carry the same claim.
     */
    Route::middleware('permission:application.view_any_office')
        ->get('or-records', [OrRecordController::class, 'index']);
    /*
     * Fee adjustment is GONE [client, 2026-09-06]: the fee is system-computed
     * and BPLO cannot change it.
     *
     * It comes from the revenue-code rules in FeeCalculator, is assessed once at
     * submission, and is the figure the applicant has been looking at ever since
     * — so there is no moment at which moving it would not move a number
     * somebody had already decided to pay. The `fee.adjust` permission is left
     * in RbacSeeder rather than dropped, because revoking a permission is a
     * migration on live role rows and nothing now grants a route with it; if
     * BPLO turns out to need this, the route comes back rather than the
     * permission being reinvented.
     */

    // Officer queues + review (application.review)
    Route::middleware('permission:application.review')->group(function () {
        Route::get('assignments', [AssignmentController::class, 'index']);
        Route::get('assignments/{assignment}', [AssignmentController::class, 'show']);
        /*
         * Take a case: become its Officer in Charge.
         *
         * In the review group and not behind `oic.assign` — that permission is
         * the power to hand a case to SOMEBODY ELSE, which is the super admin's.
         * Taking an unheld case in your own office is ordinary review work, and
         * gating it on the admin's permission would mean no officer could ever
         * claim anything.
         */
        Route::post('assignments/{assignment}/claim', [AssignmentController::class, 'claim']);
        // Give it back to the office. Same group and the same reasoning as
        // claim: putting down your own case is ordinary review work, and the
        // power it needs is the office's, not the super admin's.
        Route::post('assignments/{assignment}/release', [AssignmentController::class, 'release']);
        Route::post('assignments/{assignment}/approve', [AssignmentController::class, 'approve']);
        Route::post('assignments/{assignment}/return', [AssignmentController::class, 'return']);
        /*
         * Change what an open return asks for, without returning again.
         *
         * The same permission as Return, because it is the same act by the
         * same officer on the same case — an amendment to an instruction they
         * have already given. A second Return is not legal (Returned goes
         * only forward) and should not be: the filing is on the applicant's
         * desk, and bouncing it would interrupt a repair already under way.
         */
        Route::post('assignments/{assignment}/amend-return', [AssignmentController::class, 'amendReturn']);
        /*
         * An officer corrects the filing's own answers, in Edit mode.
         *
         * Same permission as the rest of review, and the same validation the
         * APPLICANT's form applies — it calls that validator rather than
         * carrying a copy. Every changed field is audited with the officer
         * named: a declared answer changed by somebody else has to say so.
         */
        Route::put('applications/{application}/fields', [BusinessController::class, 'updateAsOfficer']);
        /*
         * The office's third answer, on the same permission as its other two.
         *
         * It is not behind an extra gate, and that is deliberate rather than
         * an oversight: refusing a permit is the same officer, on the same
         * case they are holding, making the same kind of decision as
         * approving it. A separate permission would mean an office whose
         * officer can GRANT a clearance cannot refuse one, which is not a
         * shape any LGU works in.
         *
         * What it costs — the business permit is suspended — is a
         * consequence the WORKFLOW applies, not a second authority the
         * officer needs. BPLO holds the lift.
         */
        Route::post('assignments/{assignment}/reject', [AssignmentController::class, 'reject']);
        Route::post('assignments/{assignment}/checks', [AssignmentController::class, 'checks']);
        /*
         * The filing's RA 11032 processing category, set by the office reading
         * it. In this group on purpose: `application.review` is what every one
         * of the seven offices holds and no applicant does, which is exactly
         * the client's "all office admins" and no wider. Which office may set
         * it on WHICH filing is AssignmentController::authorizeDepartment's
         * decision, the same as approve and return above.
         */
        Route::post('assignments/{assignment}/classification', [AssignmentController::class, 'classify']);
    });
    /*
     * BPLO marks a bill paid over the counter at City Hall [Ken, 4 Oct 2026],
     * and since the thesis panel's revisions only the officer holding BPLO's
     * assignment on the filing may (matrix item 1).
     *
     * Outside the review group on purpose. Inside it, the super admin — who
     * holds no `application.review` — was refused by the middleware with a
     * bare "no permission", while Ken's rule is one sentence for everyone who
     * is not the holder. `PaymentController::authorizeCaseHolder` asks for
     * `application.review` itself, so nothing is wider than it was.
     */
    Route::post('applications/{application}/counter-payment', [PaymentController::class, 'counterPayment']);
    /*
     * Rejecting the whole application is not a per-office power. Each office
     * reviews its own clearance and returns its own assignment; ending the
     * application belongs to the issuing office (BPLO) and the super admin.
     * Otherwise a market administrator could terminate a business permit that
     * every other office had already cleared.
     */
    Route::middleware('permission:application.reject')
        ->post('applications/{application}/reject', [ApplicationController::class, 'reject']);
    // OIC: (re)assign an officer to an assignment (oic.assign)
    Route::middleware('permission:oic.assign')
        ->post('assignments/{assignment}/assign', [AssignmentController::class, 'assign']);

    // Inspections (inspection.manage)
    Route::middleware('permission:inspection.manage')->group(function () {
        Route::get('inspections', [InspectionController::class, 'index']);
        // Above `inspections/{inspection}`, or the binding would take the word.
        Route::get('inspections/inspector-names', [InspectionController::class, 'inspectorNames']);
        Route::get('inspections/{inspection}', [InspectionController::class, 'show']);
        Route::post('inspections/{inspection}/conduct', [InspectionController::class, 'conduct']);
        // The OBO confirms the Certificate of Occupancy's names before a pass releases it.
        Route::get('inspections/{inspection}/certificate-names', [InspectionController::class, 'certificateNames']);
        Route::post('inspections/{inspection}/reschedule', [InspectionController::class, 'reschedule']);
        /*
         * The inspector's name, typed for the record (client, 5 October 2026).
         * It replaced the claim/release pair that made the inspector an
         * account. On `inspection.manage` with the rest because it is the same
         * people and the same act: saying who went is part of running the
         * visit, not a decision on the application.
         */
        Route::patch('inspections/{inspection}/inspector', [InspectionController::class, 'nameInspector']);
        /*
         * Re-inspection after a failure. On `inspection.manage` with the rest,
         * because it is the same act as scheduling the first visit and the same
         * people do it — the office that failed the premises, and BPLO/admin.
         * It is not a decision on the application, so it does not belong with
         * `application.reject`: nothing here approves, and the filing stays for
         * inspection until somebody conducts the new visit.
         */
        Route::post('inspections/{inspection}/reinspect', [InspectionController::class, 'reinspect']);
        // Who should take a re-inspection or a moved visit, for the date picked (27 October 2026).
        Route::get('inspections/{inspection}/suggestion', [InspectionController::class, 'suggestFor']);

        /*
         * The office books its FIRST visit on one permit and picks the date.
         *
         * Addressed by permit code rather than inspection id because no
         * inspection exists yet — this is what creates one. Same permission as
         * the rest of the group: it is the same act by the same people, and the
         * office boundary is enforced in the controller against the permit's
         * issuing department.
         */
        Route::post(
            'applications/{application}/permits/{code}/inspection',
            [InspectionController::class, 'schedule'],
        );
        // Who should take it, for the date the officer picked (27 October 2026).
        Route::get(
            'applications/{application}/permits/{code}/inspection-suggestion',
            [InspectionController::class, 'suggest'],
        );

        /*
         * The office's pool of inspectors [client, 27 October 2026]: the
         * people its visits are suggested to. Same permission, same people,
         * and the controller pins every write to the caller's own office.
         */
        Route::get('inspectors', [InspectorController::class, 'index']);
        Route::get('inspectors/accounts', [InspectorController::class, 'accounts']);
        Route::post('inspectors', [InspectorController::class, 'store']);
        Route::post('inspectors/suggest-areas', [InspectorController::class, 'suggestAreas']);
        Route::post('inspectors/apply-areas', [InspectorController::class, 'applyAreas']);
        Route::put('inspectors/{inspector}', [InspectorController::class, 'update']);
        Route::delete('inspectors/{inspector}', [InspectorController::class, 'destroy']);
        Route::post('inspectors/{inspector}/leaves', [InspectorController::class, 'storeLeave']);
        Route::delete('inspectors/{inspector}/leaves/{leave}', [InspectorController::class, 'destroyLeave']);
    });

    /*
     * Business owners as an office reads them, and one owner's profile
     * [client, 20 October 2026]. `permit.view_all`, the permission the
     * Permits table already runs on, so every office whose Owner column links
     * here can follow the link. The controller narrows each office to the
     * owners on its own caseload (ApplicationVisibility).
     */
    Route::middleware('permission:permit.view_all')->group(function () {
        /*
         * The names an office prints on its own certificate [client, 3
         * November 2026], read and set from its Permits page. Pinned to the
         * caller's own department in the controller.
         */
        Route::get('certificate-signatories', [OfficeSignatoryController::class, 'show']);
        Route::put('certificate-signatories', [OfficeSignatoryController::class, 'update']);
        Route::get('owner-profiles', [OwnerProfileController::class, 'index']);
        Route::get('owner-profiles/{owner}', [OwnerProfileController::class, 'show']);
    });

    // Permits — list/show (owner or permit.view_all, enforced in controller)
    Route::get('permits', [PermitController::class, 'index']);
    Route::get('permits/{permit}', [PermitController::class, 'show']);
    // Permit certificate PDF (owner-of or permit.view_all, enforced in controller)
    Route::get('permits/{permit}/pdf', [PermitController::class, 'pdf']);
    /*
     * Lifting a suspension is BPLO's, on the same permission that mints the
     * certificate in the first place. The suspension is automatic; this is
     * the human overruling it, and it is the only door back for a permit
     * whose refused clearance is not going to be re-applied for.
     */
    Route::middleware('permission:permit.issue')
        ->post('permits/{permit}/lift-suspension', [PermitController::class, 'liftSuspension']);
    /*
     * Revoking a permit — BPLO (the Mayor's Permit only) and the super admin
     * (any), checked in the controller; the clearance offices hold the
     * permission for Change status but never revoke (Ken, 5 October 2026).
     * Checklist item 23. Its own permission rather than `permit.issue`, which
     * the lift above uses: A26 named `permit.revoke` as the thing to add, and
     * taking a certificate away is a different act from minting one.
     */
    Route::middleware('permission:permit.revoke')
        ->post('permits/{permit}/revoke', [PermitController::class, 'revoke']);

    /*
     * Change status and its history [client, 5 October 2026]. The options and
     * the history are reads any permit reader may make of a permit it can see
     * (the controller checks that); changing is the issuing office's, behind
     * the same permission as revoking.
     */
    Route::get('permits/{permit}/status-options', [PermitController::class, 'statusOptions']);
    Route::get('permits/{permit}/history', [PermitController::class, 'history']);
    // The requirements submitted for a permit, for its owner and its readers.
    Route::get('permits/{permit}/requirements', [PermitController::class, 'requirements']);
    // Who may is the controller's: the issuing office (permit.revoke), or the super admin.
    Route::post('permits/{permit}/status', [PermitController::class, 'status']);

    // Chatbot (Gemini in front of the rule-based assistant; self-scoped, one conversation per user)
    Route::get('chatbot/messages', [ChatbotController::class, 'index']);
    Route::post('chatbot/messages', [ChatbotController::class, 'store']);

    // Notifications (self-scoped)
    /*
     * Both nav badges in one call. Deliberately NOT inside the
     * `message.participate` group: the badge is drawn on every screen for every
     * seat, and an officer without that permission still has notifications.
     * The counts are scoped to the reader inside the controller.
     */
    /*
     * The other half of what a barred account keeps: the badge that says
     * something is waiting, and the notices themselves - which carry the
     * reason the restriction was recorded, and are therefore the first thing
     * such an owner is sent to read.
     *
     * Marking one read is a write and stays open with them. It changes
     * nothing about the account's standing, and a list you may read but never
     * clear would keep telling an owner they have unopened mail they have
     * opened.
     */
    Route::withoutMiddleware('unrestricted')->group(function () {
        Route::get('unread-summary', [MessageController::class, 'unreadSummary']);
        Route::get('notifications', [NotificationController::class, 'index']);
        Route::post('notifications/read-all', [NotificationController::class, 'readAll']);
        Route::post('notifications/{notification}/read', [NotificationController::class, 'read']);
    });

    // Analytics (analytics.view)
    Route::middleware('permission:analytics.view')->group(function () {
        Route::get('analytics/summary', [AnalyticsController::class, 'summary']);
        Route::get('analytics/export', [AnalyticsController::class, 'export']);
        /*
         * The Analytics Dashboard (spec §1), one screen for every office
         * (checklist 2026-09-27, item 1).
         *
         * `analytics.view` is on every office admin, BPLO and the super admin.
         * It is NOT a register-wide read any more: the controller asks
         * App\Support\AnalyticsOffice which office the request is answered for,
         * and an office account gets its own office or a 403. Only readers with
         * `application.view_any_office` may name another office or "all".
         * summary/export above are register-wide and refuse everyone else.
         */
        Route::get('analytics/dashboard', [AnalyticsController::class, 'dashboard']);
        Route::get('analytics/dashboard/report', [AnalyticsController::class, 'dashboardReport']);
        /*
         * Report Generation (checklist 2026-09-27, item 7): five LGU-format
         * reports over a chosen period, as JSON for the printable screen and as
         * CSV. Same permission and the same office boundary as the dashboard —
         * ReportController asks AnalyticsOffice, as AnalyticsController does.
         */
        Route::get('analytics/reports', [ReportController::class, 'index']);
        Route::get('analytics/reports/{report}', [ReportController::class, 'show'])
            ->where('report', '[a-z-]+');
        Route::get('analytics/reports/{report}/csv', [ReportController::class, 'csv'])
            ->where('report', '[a-z-]+');
        /*
         * Custom Report (client, 19 October 2026): the reader picks what to
         * count, which numbers, filters and breakdown. Same permission and the
         * same office boundary as Reports above — CustomReportController asks
         * AnalyticsOffice on every call. POST because a definition is a JSON
         * object, not a query string; none of the POSTs but `saved` writes.
         * Saved set-ups are the caller's own (404 for anyone else's).
         */
        Route::get('analytics/custom-reports/catalogue', [CustomReportController::class, 'catalogue']);
        Route::post('analytics/custom-reports/run', [CustomReportController::class, 'run']);
        Route::post('analytics/custom-reports/export/{format}', [CustomReportController::class, 'export'])
            ->where('format', 'csv|xlsx|pdf');
        Route::get('analytics/custom-reports/saved', [CustomReportController::class, 'savedIndex']);
        Route::post('analytics/custom-reports/saved', [CustomReportController::class, 'savedStore']);
        Route::patch('analytics/custom-reports/saved/{savedReport}', [CustomReportController::class, 'savedUpdate'])
            ->whereNumber('savedReport');
        Route::delete('analytics/custom-reports/saved/{savedReport}', [CustomReportController::class, 'savedDestroy'])
            ->whereNumber('savedReport');
        /*
         * Business Growth Analysis and Renewal Risk Prediction lived here, with
         * their PDF reports, the fitted renewal model and the per-permit
         * follow-up button. All six routes went with the two screens
         * (checklist 2026-09-27, "Manage Approved Permits", item 6). What was
         * worth keeping moved onto the dashboard payload — permits approaching
         * expiry and new-versus-closed businesses per month — so it is served
         * by `analytics/dashboard` above. To bring a screen back, restore its
         * route, controller method, AnalyticsDatasets entry and Support class
         * from git history together; none of them works alone.
         */

        /*
         * Manual refresh, for when waiting for the nightly run will not do — a
         * demo, or an officer who has just filed something and wants the figures
         * to include it.
         *
         * Throttled because one call recomputes the whole register: every
         * dashboard window for the city and for each office, plus the two
         * oversight screens — a few dozen variants and a few seconds of query
         * and arithmetic.
         * It used to push all of that to a separate R service over HTTP; the
         * work is now in-process, which removes the network but not the cost.
         * Holding it to a few calls a minute stops a held-down button turning
         * into a self-inflicted load test on the database every page load shares.
         */
        Route::post('analytics/refresh', [AnalyticsController::class, 'refresh'])
            ->middleware('throttle:4,1');
    });

    /*
     * Permit Processing Time Monitoring — spec §6, "(Super Admin)".
     *
     * Its own permission, and the only analytics screen the super admin holds.
     * This one measures the DEPARTMENTS, BPLO among them, so it sits with the
     * office doing the oversight rather than the office being overseen. See the
     * note on the admin role in RbacSeeder.
     */
    Route::middleware('permission:analytics.processing_time')->group(function () {
        Route::get('analytics/processing-time', [AnalyticsController::class, 'processingTime']);
        Route::get('analytics/processing-time/report', [AnalyticsController::class, 'processingTimeReport']);
        /*
         * Office Performance (issue #102) — the same six offices, compared
         * rather than charted one at a time.
         *
         * Same permission as its neighbour above, for the same reason and not
         * merely by proximity: it ranks the departments against each other and
         * against RA 11032, so BPLO reading it would be reading a league table
         * it is in. `analytics.view` would have been the wrong door even though
         * BPLO is the office that most wants this screen.
         *
         * No `/report` companion. The other four screens have one because the
         * client files their PDFs; nobody has asked for this one, and a PDF
         * route is a Blade view plus a fixture plus a place for the printed
         * figures to drift from the screen's. Adding it later is this line
         * plus a view.
         */
        Route::get('analytics/office-performance', [AnalyticsController::class, 'officePerformance']);
        /*
         * No staffing-simulation route. App\Support\Des is a complete, tested
         * discrete-event simulation, but it is out of scope for the delivered
         * flow: the client's paper has six features and DES is not one of them.
         * It stays on disk with its unit tests; wiring it up is a two-line
         * change here plus the controller if the feature is ever brought back.
         */
    });

    // Admin — user management (user.manage) + activation toggle (owner.manage_status)
    Route::prefix('admin')->group(function () {
        Route::middleware('permission:user.manage')->group(function () {
            Route::get('users', [UserController::class, 'index']);
            Route::post('users', [UserController::class, 'store']);
            Route::put('users/{user}', [UserController::class, 'update']);
            /*
             * The roles the officer form may offer, with the labels the register
             * already holds. On `user.manage` because it exists to fill in that
             * form; whoever may create an officer may see what an officer can be.
             */
            Route::get('roles', [UserController::class, 'roles']);
        });
        /*
         * Caseload read and move sit on `oic.assign`, not `user.manage`.
         *
         * Naming who handles a case is the OIC's power, and it is already the
         * permission guarding the per-application version of exactly this act
         * (assignments/{assignment}/assign above). Putting the bulk move on
         * `user.manage` instead would mean an account that may correct a
         * surname could also empty an office's queue — a different decision
         * wearing the same permission. The Officer Assignment screen hides the
         * control when the reader lacks this.
         */
        Route::middleware('permission:oic.assign')->group(function () {
            Route::get('users/{user}/caseload', [UserController::class, 'caseload']);
            Route::post('users/{user}/reassign-caseload', [UserController::class, 'reassignCaseload']);
            /*
             * The same act from the other end: give this officer work nobody
             * holds. On `oic.assign` with its sibling above, because that
             * permission names who handles a case whichever way it moves.
             */
            Route::post('users/{user}/take-cases', [UserController::class, 'takeCases']);
            /*
             * The OIC register: every office's caseload in one list, and the
             * officers one row may be moved to.
             *
             * Same permission as the move itself and as the per-officer caseload
             * above, because it is the same power seen from the other side —
             * this lists cases and picks an officer, that lists officers and
             * picks cases. An office reader must not hold it: the list names
             * every office's holder, which is the cross-office read the boundary
             * refuses everywhere else.
             */
            Route::get('oic-assignments', [OicAssignmentController::class, 'index']);
            Route::get('oic-assignments/{assignment}/candidates', [OicAssignmentController::class, 'candidates']);
        });
        /*
         * Who has written to the System Administrator.
         *
         * `user.manage` is the gate because it is the seat being written TO:
         * the officers on this list cannot edit their own details, and this is
         * where they ask the account that can.
         */
        Route::middleware('permission:user.manage')
            ->get('staff-messages', [MessageController::class, 'adminThreads']);

        Route::middleware('permission:owner.manage_status')->group(function () {
            Route::post('users/{user}/toggle-active', [UserController::class, 'toggleActive']);
            Route::get('businesses', [BusinessStatusController::class, 'index']);
            /*
             * Who is barred, rather than which shopfronts are. A blacklisting
             * is a finding against a person and it bars every business they
             * hold, so the register that lists it is a register of people.
             */
            Route::get('blacklisted-owners', [BusinessStatusController::class, 'blacklistedOwners']);
            /*
             * The way back, as ONE act.
             *
             * A blacklisting falls on the person and reaches everything they
             * own, so releasing one shopfront while the others stayed barred
             * left the register contradicting itself. It goes on as one act
             * and it comes off as one.
             */
            Route::post('owners/{owner}/lift-blacklist', [BusinessStatusController::class, 'liftOwnerBlacklist']);
            Route::post('businesses/{business}/status', [BusinessStatusController::class, 'updateStatus']);
            /*
             * Business Owner Status, one row per owner [client, 5 October 2026]:
             * the roster of people, their status (Active or Blacklisted), and
             * its history.
             */
            Route::get('owners', [BusinessStatusController::class, 'owners']);
            Route::post('owners/{owner}/status', [BusinessStatusController::class, 'ownerStatus']);
            Route::get('owners/{owner}/history', [BusinessStatusController::class, 'ownerHistory']);
            /*
             * The other half of FO-003's section II. Same permission as the
             * status change: both are the register's own facts about a
             * business, set by an admin rather than by its owner, and an
             * account that may blacklist a business is not meaningfully
             * restrained by being unable to transfer one.
             */
            Route::post('businesses/{business}/owner', [BusinessStatusController::class, 'transferOwner']);
        });
        Route::middleware('permission:audit.view')
            ->get('audit-logs', [AuditLogController::class, 'index']);
        /*
         * Importing the old register (Ken's checklist, 27 September 2026).
         * `data.import` is the super admin's alone — see RbacSeeder.
         */
        Route::middleware('permission:data.import')->group(function () {
            Route::get('legacy-imports', [LegacyImportController::class, 'index']);
            Route::get('legacy-imports/guide', [LegacyImportController::class, 'guide']);
            Route::get('legacy-imports/template', [LegacyImportController::class, 'template']);
            Route::post('legacy-imports/csv', [LegacyImportController::class, 'previewCsv']);
            Route::get('legacy-imports/{legacyImport}', [LegacyImportController::class, 'show']);
            Route::post('legacy-imports/{legacyImport}/run', [LegacyImportController::class, 'run']);
        });

        /*
         * The payment gateway switch (docs/payment-gateway.md). Super admin
         * only — checked by ROLE in the controller rather than by a permission,
         * because a new permission would have to be seeded into the live
         * register before anyone could use it, and this is exactly one role's
         * decision by Ken's instruction.
         */
        Route::get('payment-gateway', [PaymentGatewayController::class, 'show']);
        Route::put('payment-gateway', [PaymentGatewayController::class, 'update']);
        Route::post('payment-gateway/test', [PaymentGatewayController::class, 'test'])
            ->middleware('throttle:10,1');
    });
});
