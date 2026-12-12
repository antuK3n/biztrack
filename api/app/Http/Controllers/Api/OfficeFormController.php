<?php

namespace App\Http\Controllers\Api;

use App\Enums\ApplicationStatus;
use App\Enums\ClearanceStatus;
use App\Http\Controllers\Controller;
use App\Models\Application;
use App\Models\ApplicationDocument;
use App\Models\ApplicationOfficeForm;
use App\Models\PermitType;
use App\Services\NotificationService;
use App\Services\WorkflowService;
use App\Support\ApplicationVisibility;
use App\Support\Audit;
use App\Support\DownloadLog;
use App\Support\Ml\Documents\UploadVerification;
use App\Support\OfficeFormAnswers;
use App\Support\OfficeFormRules;
use App\Support\OfficerEditRules;
use App\Support\PdfFile;
use App\Support\RenewalPrefill;
use App\Support\SanitaryPrefill;
use App\Support\SheetRequirements;
use Barryvdh\DomPDF\Facade\Pdf;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * Per-office application form payloads (UI prototype Parts 4-7, pages 040-044).
 * Opaque JSON keyed by permit type; no manuscript equivalent.
 *
 * Two writers share one payload: the applicant answers the questions only they
 * can answer, and the reviewing officer records the issuance dates only the
 * office can know. Anything the system already knows (application type, filing
 * date, which certificate the FSIC is for, the floor area, storey count, site
 * tenure and authorised representative the zoning sheet carries, and the
 * owner's home address from the account) is derived here and never asked.
 */
class OfficeFormController extends Controller
{
    /**
     * Permit types with an applicant-facing form sheet.
     *
     * The list moved onto PermitType when the clearance stage was built: it is
     * a fact about the permit type, and the stage has to answer "does Apply
     * open a form?" without going through this controller.
     */
    private const FORM_PERMIT_CODES = PermitType::OFFICE_FORM_CODES;

    /** Issuance dates: recorded by the reviewing office, never by the applicant. */
    private const OFFICER_KEYS = OfficerEditRules::SHEET_OFFICE_USE;

    /** GET — owner-of or application.view_all. Derived answers are merged in. */
    /**
     * What a sheet is OFFERED, and where each offer came from.
     *
     * Two sources, one channel. Last year's answers (`RenewalPrefill`) and a
     * reading of the filing (`SanitaryPrefill` — the sanitary classification
     * from the line of business). The previous filing wins where both speak:
     * it was given on a form the applicant signed. `prefill_from` names the
     * source per key so the browser's flag says "from your previous
     * application" or "suggested", whichever is true.
     *
     * The account was a third source (`AccountPrefill`, the owner's home
     * address) until the client had it locked rather than offered (10
     * November 2026). It is a derived answer now (`OfficeFormAnswers::derive`),
     * so it arrives in `form_data` and is never offered here.
     *
     * @return array{prefill: array<string, mixed>, prefill_from: array<string, string>}
     */
    private function prefillFor(Application $application, string $code, array $stored): array
    {
        $previous = RenewalPrefill::forSheet($application, $code);
        // A reading of the filing itself — the Sanitary classification from the
        // line of business. Last year's answer outranks it.
        $suggested = array_diff_key(SanitaryPrefill::forSheet($application, $code, $stored), $previous);

        return [
            'prefill' => $previous + $suggested,
            'prefill_from' => array_fill_keys(array_keys($previous), 'previous')
                + array_fill_keys(array_keys($suggested), 'application'),
        ];
    }

    public function index(Request $request, Application $application): JsonResponse
    {
        $this->authorizeView($request, $application);

        $stored = ApplicationOfficeForm::with('permitType:id,code')
            ->where('application_id', $application->id)
            ->get()
            ->keyBy(fn (ApplicationOfficeForm $f) => $f->permitType?->code);

        // Every form-bearing permit type on the application shows up, even
        // before the applicant saves anything, so the wizard can render the
        // derived answers on a form the applicant has not opened yet.
        $codes = $application->permitTypes()
            ->pluck('code')
            ->filter(fn (string $code) => in_array($code, self::FORM_PERMIT_CODES, true))
            ->merge($stored->keys())
            ->unique()
            ->values();

        $forms = $codes
            ->filter(fn (string $code) => $this->readableCode($request, $code))
            ->values()
            ->map(fn (string $code) => [
                'permit_type_code' => $code,
                /*
                 * Has the applicant actually saved anything against this sheet?
                 *
                 * `form_data` cannot answer that. It is never empty —
                 * OfficeFormAnswers::derive fills a sheet the applicant has
                 * never opened with the answers the filing already holds, which
                 * is the whole point of the block above. So a caller asking
                 * "which of these did they submit?" reading non-emptiness gets
                 * every sheet, every time.
                 *
                 * ApplicationResource has carried this flag for the officer's
                 * review screen since that screen was built, for the same
                 * reason. The applicant's own filing page now asks the same
                 * question (checklist item 24) and was drawing five blank
                 * statutory forms under "the forms you submitted" without it.
                 */
                'form_saved' => isset($stored[$code]),
                'form_data' => OfficeFormAnswers::derive($application, $code, $stored[$code]->form_data ?? []),
                /*
                 * What this office's paper asks the applicant to bring. It
                 * rides on this payload rather than on an endpoint of its own
                 * because the sheet renders it, the sheet already loads this,
                 * and a second round trip would buy nothing — the same
                 * reasoning ReferenceController gives for the zoning maps.
                 *
                 * Which sheets have one is `SheetRequirements`' business, not
                 * this controller's: CPDD's checklist and CENRO's FOR RENEWAL
                 * row are two answers to one question, and the officer's review
                 * screen asks it too.
                 *
                 * Null, not empty, for a sheet with none: an empty array reads
                 * as "this office asks for nothing", which is a claim, and it is
                 * not one CHO, BFP or OBO have made.
                 */
                'requirements' => SheetRequirements::for($application, $code),
                /*
                 * ── Last year's answers, OFFERED not applied ──────────────────
                 *
                 * A renewal's office form is the same form as a new
                 * application's, so the office wants the same facts about the
                 * premises every year — and nothing carried them forward, so
                 * applicants re-typed the water source and the sanitary
                 * classification annually while last year's answers sat one
                 * relation away.
                 *
                 * A SEPARATE key from `form_data`, deliberately. The client's
                 * decision was "filled in and flagged, per field": the applicant
                 * has to be able to see which answers came from last year and
                 * confirm them. Folding these into `form_data` would make a
                 * carried answer indistinguishable from a reviewed one the
                 * moment the sheet reloaded — and would have the client autosave
                 * them straight into the register as the applicant's own words,
                 * on a statutory form they sign.
                 *
                 * So the sheet seeds its empty fields from this, flags each one,
                 * and only writes when the applicant saves. Once an answer is in
                 * `form_data` it stops being offered here, which is what makes
                 * the flag clear itself.
                 *
                 * Empty for a new filing, for a first renewal, and for a prior
                 * filing that never saved this sheet. See `RenewalPrefill` for
                 * the three kinds of answer that never carry.
                 */
                ...$this->prefillFor($application, $code, $stored[$code]->form_data ?? []),
            ])
            ->values();

        return response()->json(['data' => $forms]);
    }

    /**
     * POST — one file into one slot of the zoning checklist.
     *
     * Owner only, and only while the sheet itself is theirs to write. The
     * checklist is part of the sheet: an office that has accepted the form has
     * accepted the documents attached to it, and swapping a title deed
     * underneath an approval is the same defect as rewriting an answer.
     *
     * Deliberately NOT `HeldPermits`: that mechanism keys its files on
     * `permit_type_id` and deletes every other row carrying the same permit, so
     * routing checklist uploads through it would have each new attachment
     * silently delete the applicant's certificate — and the certificate delete
     * the checklist. These leave `permit_type_id` null and are found by their
     * document type. See the note on ZoningRequirements::uploads.
     */
    public function storeRequirement(
        Request $request,
        Application $application,
        string $permitTypeCode,
        string $documentCode,
    ): JsonResponse {
        [$permitType] = $this->authorizeRequirementWrite($request, $application, $permitTypeCode, $documentCode);

        $request->validate([
            'file' => ['required', 'file', 'mimes:pdf,jpg,jpeg,png,webp', 'max:10240'],
        ], [
            'file.required' => 'Choose the file to upload.',
            'file.max' => 'The file may not be larger than 10MB.',
            'file.mimes' => 'Upload a PDF, JPG, PNG, WEBP, HEIC or TIFF file.',
        ]);

        $file = $request->file('file');
        $typeId = SheetRequirements::documentType($permitTypeCode, $documentCode)->id;

        /*
         * The same bytes twice is not a second copy — see the longer note
         * on `DocumentController::store`, which does this for the business
         * permit's own requirements. A slot here takes as many files as
         * the applicant has, and two identical ones are not two: nobody
         * can act on the difference, because there is none.
         *
         * Against the NEWEST only, so A-then-B-then-A still records that
         * the applicant went back to the first version.
         */
        $hash = hash_file('sha256', $file->getRealPath());
        $sameAgain = ApplicationDocument::where('application_id', $application->id)
            ->where('document_type_id', $typeId)
            ->whereNull('permit_type_id')
            ->latest('id')
            ->first();

        if ($sameAgain === null || $sameAgain->file_hash !== $hash) {
            $ext = $file->getClientOriginalExtension() ?: $file->guessExtension();
            $filename = Str::uuid()->toString().'.'.$ext;
            $directory = "private/documents/{$application->id}";

            Storage::disk('local')->putFileAs($directory, $file, $filename);

            $document = ApplicationDocument::create([
                'application_id' => $application->id,
                'document_type_id' => $typeId,
                'original_filename' => $file->getClientOriginalName(),
                'stored_path' => "{$directory}/{$filename}",
                'mime_type' => $file->getClientMimeType(),
                'size_bytes' => $file->getSize(),
                'file_hash' => $hash,
            ]);
            Audit::log('document.uploaded', $document);
            // Automated Document Verification: a verdict beside the new file,
            // never a refusal. A re-sent identical file keeps its first verdict.
            UploadVerification::run($document);
        } else {
            $document = $sameAgain;
            Audit::log('document.uploaded', $document);
        }

        /*
         * It ADDS. This replaced — `forgetRequirement(…, $document->id)`
         * deleted every other file under the code — on the reasoning that
         * CPDD should never have to work out which of two tax declarations
         * is the live one.
         *
         * The business permit form has always taken many files per
         * requirement, and the client asked for these to match it on 30
         * September 2026. The old rule also destroyed silently: the second
         * page of a lease deleted the first, with nothing said.
         *
         * The officer's question is answered by order instead — the list is
         * newest first — and by Remove, which now takes one file rather
         * than clearing the slot.
         */

        return response()->json([
            'data' => [
                'permit_type_code' => $permitType->code,
                'requirements' => SheetRequirements::for($application, $permitTypeCode),
            ],
        ], 201);
    }

    /**
     * GET — Section X of MCG-CPDD-FO-003 v1.2 as a printable page.
     *
     * The declaration is sworn before a notary and the online flow has no step
     * for that at all (questions-for-malabon C9 item 2). Until the LGU settles
     * how notarisation is meant to work in this channel, the one useful thing
     * BizTrack can do is hand the applicant the exact page the notary expects,
     * with their filing already named on it — so what comes back as a scan can
     * be matched to an application rather than to a business name.
     *
     * Readable by anyone who may view the filing, not just the owner: CPDD
     * looking at a notarised scan has an obvious reason to want the blank it
     * was made from.
     */
    public function declarationTemplate(Request $request, Application $application, string $permitTypeCode): Response
    {
        $this->authorizeView($request, $application);

        /*
         * ── The sheets that hand out a sworn page ────────────────────────
         *
         * CPDD's Section X declaration, and BFP's affidavit of undertaking
         * that nothing substantial about the building has changed. Both are
         * named on their paper with no prescribed layout printed for them, so
         * the applicant would otherwise be inventing the wording or paying a
         * notary to.
         *
         * OBO's Certificate of Completion is deliberately NOT here. The
         * Building Official issues Form B-10, prescribes its layout and wants
         * its own copy back sealed by the architect — our rendering of it
         * would look official, would not be, and could be refused at the
         * counter. The checklist points at the office instead.
         */
        $template = match ($permitTypeCode) {
            'ZONING' => ['pdf.zoning-declaration', 'locational-clearance-declaration'],
            'FSIC' => ['pdf.fsic-undertaking', 'fsic-affidavit-of-undertaking'],
            default => null,
        };
        abort_if($template === null, 404, 'That form has no declaration.');

        $application->loadMissing('business');

        /*
         * Two values, and only two.
         *
         * The page used to be handed the business address and the applicant's
         * name as well, for a masthead and a pre-printed signature line that no
         * longer exist. What is left is what identifies the filing a scan
         * belongs to — see the note in the view for why nothing about the
         * BUSINESS itself is printed on a page that gets sworn to.
         */
        $pdf = Pdf::loadView($template[0], [
            'tracking_id' => $application->tracking_id ?? '',
            'business_name' => $application->business?->name ?? '',
        ]);

        return DownloadLog::record(
            PdfFile::render($pdf)->download("{$template[1]}-{$application->tracking_id}.pdf"),
            'declaration',
            $application,
        );
    }

    /** DELETE — take one checklist file back off. */
    public function destroyRequirement(
        Request $request,
        Application $application,
        string $permitTypeCode,
        string $documentCode,
    ): JsonResponse {
        [$permitType] = $this->authorizeRequirementWrite($request, $application, $permitTypeCode, $documentCode);

        $data = $request->validate([
            /*
             * WHICH file. A slot held one until 30 September 2026, so
             * clearing the code was the same thing as removing the file;
             * now that it holds several, Remove beside the second page of a
             * lease would take the first page with it.
             *
             * Optional, so a client that has not been updated still clears
             * the slot — which is what it has always done and what its
             * button says. Making it required would turn an open tab into a
             * 422 on a control that worked a minute ago.
             */
            'document_id' => ['sometimes', 'nullable', 'integer'],
        ]);

        $this->forgetRequirement(
            $application,
            $documentCode,
            null,
            $data['document_id'] ?? null,
        );

        return response()->json([
            'data' => [
                'permit_type_code' => $permitType->code,
                'requirements' => SheetRequirements::for($application, $permitTypeCode),
            ],
        ]);
    }

    /**
     * The three checks both checklist writes share, in one place.
     *
     * @return array{0: PermitType}
     */
    private function authorizeRequirementWrite(
        Request $request,
        Application $application,
        string $permitTypeCode,
        string $documentCode,
    ): array {
        abort_unless(
            $application->applicant_user_id === $request->user()->id,
            403,
            'This application is not yours.'
        );

        abort_unless(
            SheetRequirements::accepts($permitTypeCode, $documentCode),
            404,
            'That is not a requirement on this checklist.',
        );

        $permitType = PermitType::where('code', $permitTypeCode)->firstOrFail();

        abort_unless(
            $application->permitTypes()->where('permit_types.id', $permitType->id)->exists(),
            422,
            'That permit type is not part of this application.'
        );

        abort_unless(
            $this->ownerMayEdit($application, $permitType),
            422,
            'This form can no longer be edited, so its requirements are fixed as CPDD received them.'
        );

        return [$permitType];
    }

    /**
     * Drop this slot's files, the stored copies with them.
     *
     * A "removed" document still on disk is not removed, and it stays
     * downloadable through /documents/{id}/download for as long as it is there
     * — the same reasoning, and the same failure, as HeldPermits::forget.
     */
    /**
     * Take files off a checklist slot.
     *
     * `$keepId` spares one — it existed for the replace-on-upload rule,
     * which is gone. `$onlyId` removes exactly one and leaves the rest,
     * which is what Remove means now that a slot holds several. Neither
     * given, the whole slot is cleared, which is what an un-updated client
     * asks for.
     */
    private function forgetRequirement(
        Application $application,
        string $documentCode,
        ?int $keepId,
        ?int $onlyId = null,
    ): void {
        $query = ApplicationDocument::where('application_id', $application->id)
            ->whereHas('documentType', fn ($q) => $q->where('code', $documentCode));

        if ($onlyId !== null) {
            $query->whereKey($onlyId);
        }

        if ($keepId !== null) {
            $query->whereKeyNot($keepId);
        }

        foreach ($query->get() as $old) {
            if ($old->stored_path && Storage::disk('local')->exists($old->stored_path)) {
                Storage::disk('local')->delete($old->stored_path);
            }
            Audit::removed('document.removed', $old);
            $old->delete();
        }
    }

    /**
     * PUT — upserts the form payload.
     *
     * Owner: draft/returned only, and may write everything except the office
     * issuance dates. Reviewing officer: the issuance dates only, at any point
     * in the review. Derived answers are re-applied on every write, so a
     * client-supplied value for them is never trusted.
     */
    public function upsert(Request $request, Application $application, string $permitTypeCode): JsonResponse
    {
        $user = $request->user();
        $isOwner = $application->applicant_user_id === $user->id;
        /*
         * A reviewer may record issuance dates only on a filing its office is
         * part of; the permission alone is no longer enough (checklist item 56).
         *
         * Item 111 narrows it once more, to the sheet as well as the filing: the
         * issuance date on the FSIC sheet is the fire office stating when it
         * issued that certificate, so it is not the sanitary officer's to write
         * even though both offices are on the filing. readableCode() is the same
         * boundary the GET uses — a sheet you may not read is not a sheet you may
         * sign.
         */
        $isReviewer = $user->hasPermission('application.review')
            && ApplicationVisibility::canView($user, $application)
            && $this->readableCode($request, $permitTypeCode);

        abort_unless($isOwner || $isReviewer, 403, 'This application is not yours.');

        $permitType = PermitType::where('code', $permitTypeCode)->firstOrFail();

        if ($isOwner) {
            abort_unless(
                $this->ownerMayEdit($application, $permitType),
                422,
                'This form can no longer be edited. Office forms are open while the application is a draft or has been returned to you, and while a clearance you applied for is still waiting on its office.'
            );
        }

        $existing = ApplicationOfficeForm::where('application_id', $application->id)
            ->where('permit_type_id', $permitType->id)
            ->first();
        $current = $existing?->form_data ?? [];

        /*
         * ── What each answer may hold (client, 10 November 2026) ────────────
         *
         * Per sheet and per key — whole numbers, the ZIP code, the Tel. No.,
         * the pick-one lists, text lengths — see OfficeFormRules. Two kinds of
         * key are left out, because judging them could only refuse a save for
         * something the sender did not do:
         *
         *  - DERIVED answers. derive() overwrites them below whatever was
         *    posted, and the review page posts the whole sheet back, so a
         *    stale or legacy value there is never what gets stored.
         *  - For an office, answers it did NOT change. Its Save carries the
         *    applicant's whole sheet; an old answer that predates these rules
         *    must not stop the officer recording an issuance date. The office
         *    dates themselves keep the date rules below.
         *  - For the applicant, the office's own keys: they are dropped from
         *    an applicant's write below, so nothing sent there is stored.
         */
        $derivedKeys = array_keys(OfficeFormAnswers::derive($application, $permitType->code, []));
        $posted = is_array($request->input('form_data')) ? $request->input('form_data') : [];
        $toCheck = array_diff_key(
            $posted,
            array_flip([...$derivedKeys, ...($isOwner ? self::OFFICER_KEYS : [])]),
        );
        if (! $isOwner) {
            // The same "unchanged" test as the correction log below.
            $asShown = OfficeFormAnswers::derive($application, $permitType->code, $current);
            $unchanged = fn ($a, $b) => json_encode($a ?? '') === json_encode($b ?? '')
                || (is_scalar($a ?? '') && is_scalar($b ?? '') && (string) ($a ?? '') === (string) ($b ?? ''));
            $toCheck = array_filter(
                $toCheck,
                fn ($value, $key) => ! $unchanged($asShown[$key] ?? null, $value),
                ARRAY_FILTER_USE_BOTH,
            );
        }
        // Judged in the one validate() below, so every mistake is named at once.
        $sheetRules = array_intersect_key(
            OfficeFormRules::forSheet($permitType->code),
            array_flip(array_map(fn ($key) => "form_data.$key", array_keys($toCheck))),
        );

        $request->validate([
            // "present", not "required": a sheet whose every answer is derived
            // (the FSIC form) legitimately posts an empty object.
            'form_data' => ['present', 'array', 'max:512'], // guard against huge payloads
            // Absent means "save only", which is the safe default: a caller that
            // does not know about submitting cannot accidentally do it.
            'submit' => ['sometimes', 'boolean'],
            // Birthdays can never be in the future (CEC "Birthday of Owner").
            'form_data.owner_birthday' => ['sometimes', 'nullable', 'date', 'before:today'],
            // The owner's Community Tax Certificate (Occupancy sheet) was issued already.
            'form_data.owner_ctc_date' => ['sometimes', 'nullable', 'date', 'before_or_equal:today'],
            // An office cannot have issued a document on a future date.
            'form_data.building_permit_date' => ['sometimes', 'nullable', 'date', 'before_or_equal:today'],
            'form_data.fsec_date' => ['sometimes', 'nullable', 'date', 'before_or_equal:today'],
            'form_data.date_issued' => ['sometimes', 'nullable', 'date', 'before_or_equal:today'],
            // The Sanitary sheet's one date (5 October 2026). Its counts moved
            // to OfficeFormRules with every other sheet's answers.
            'form_data.pest_control_last_date' => ['sometimes', 'nullable', 'date', 'before_or_equal:today'],
            // One value per answer, on every key (client, 10 November 2026).
            'form_data.*' => [OfficeFormRules::scalar()],
            ...$sheetRules,
        ], [
            'form_data.owner_birthday.before' => "The owner's birthday must be a date in the past.",
            'form_data.building_permit_date.before_or_equal' => 'The building permit date issued cannot be in the future.',
            'form_data.fsec_date.before_or_equal' => 'The FSEC date issued cannot be in the future.',
            'form_data.date_issued.before_or_equal' => 'The date issued cannot be in the future.',
            'form_data.pest_control_last_date.before_or_equal' => 'The last pest control date cannot be in the future.',
            ...OfficeFormRules::messages(),
        ]);

        // Opaque JSON: keep the full payload, not validated()'s narrowed keys.
        $submitted = $request->input('form_data', []);

        // Belt-and-braces size cap (~16KB serialized).
        abort_if(strlen(json_encode($submitted)) > 16384, 422, 'The form payload is too large (max 16KB).');

        abort_unless(
            $application->permitTypes()->where('permit_types.id', $permitType->id)->exists(),
            422,
            'That permit type is not part of this application.'
        );

        /*
         * ── Who may write what ──────────────────────────────────────────────
         *
         * The applicant owns the answers; the office dates stay as recorded.
         *
         * An OFFICE may correct the answers on the one sheet it issues the
         * permit for — client, 4 October 2026, on finding Edit mode would not
         * let them: *"I can't edit fields. PLEASE FIX FOR ALL ADMINS/OFFICES."*
         * The gate is the department that ISSUES this permit type, strictly,
         * and not `readableCode()`: an admin who may read every office's sheet
         * is not thereby every office. A reader from another office, or the
         * super admin, keeps the old rule — the issuance dates and nothing else.
         *
         * Every corrected answer is written to the audit log by key, before and
         * after, so a sheet an office changed reads as one an office changed.
         *
         * Narrowed on 19 October 2026 to the three groups in OfficerEditRules:
         * which of the sheet's answers the issuing office may touch at all is
         * decided below, after `$corrected` is known.
         */
        $ownsSheet = $user->department_id !== null
            && $user->department_id === $this->issuingDepartmentId($permitTypeCode);

        if ($isOwner) {
            $formData = array_diff_key($submitted, array_flip(self::OFFICER_KEYS))
                + array_intersect_key($current, array_flip(self::OFFICER_KEYS));
        } elseif ($ownsSheet) {
            $formData = $submitted + $current;
        } else {
            $formData = array_intersect_key($submitted, array_flip(self::OFFICER_KEYS)) + $current;
        }

        $corrected = [];
        $reason = trim((string) $request->input('reason', ''));
        if (! $isOwner && $ownsSheet) {
            /*
             * Compared against the sheet AS READ — derived answers included —
             * because that is what the review page sends back: the whole
             * sheet it was shown, with the officer's edits laid over it. A
             * derived answer the page restates is not a correction, and
             * comparing to the bare stored row would call it one on every
             * sheet the applicant has not saved since a derivation changed.
             */
            $shown = OfficeFormAnswers::derive($application, $permitType->code, $current);
            /*
             * A derived key is never a correction: derive() below writes over
             * whatever is sent. Skipped since 10 November 2026, when OBO's
             * Documents Submitted became one that moves with the uploads —
             * a stale stored copy riding in through `$current` on a dates-only
             * save would otherwise read as a locked edit and refuse it.
             */
            $derivedAnswers = OfficeFormAnswers::derive($application, $permitType->code, []);
            $same = fn ($a, $b) => json_encode($a ?? '') === json_encode($b ?? '')
                || (is_scalar($a ?? '') && is_scalar($b ?? '') && (string) ($a ?? '') === (string) ($b ?? ''));
            foreach ($formData as $key => $value) {
                if (array_key_exists($key, $derivedAnswers)) {
                    continue;
                }
                if (! $same($shown[$key] ?? null, $value)) {
                    $corrected[$key] = ['from' => $current[$key] ?? null, 'to' => $value];
                }
            }

            /*
             * ── The three groups (OfficerEditRules) ───────────────────────
             *
             * Client, 19 October 2026: *"have restrictions on what certain
             * fields are allowed to be edited only by the admin."* The office
             * fills its own dates freely; it fixes a clerical slip on its own
             * sheet with a reason; and it never rewrites what the applicant
             * declared — that goes back through Return. This replaces the
             * 4 October rule that let the issuing office correct any answer.
             */
            $locked = array_values(array_filter(
                array_keys($corrected),
                fn ($key) => OfficerEditRules::sheetGroup($permitType->code, $key) === 'locked',
            ));
            if ($locked !== []) {
                throw OfficerEditRules::refusal(
                    OfficerEditRules::LOCKED_MESSAGE,
                    array_map(fn ($k) => "form_data.$k", $locked),
                );
            }
            $clerical = array_values(array_filter(
                array_keys($corrected),
                fn ($key) => OfficerEditRules::sheetGroup($permitType->code, $key) === 'clerical',
            ));
            if ($clerical !== [] && $reason === '') {
                throw OfficerEditRules::refusal(OfficerEditRules::REASON_MESSAGE, ['reason']);
            }
            abort_if(mb_strlen($reason) > 500, 422, 'Keep the reason under 500 characters.');
        }

        /*
         * ── Only the officer on the case, and only until the permit is out ──
         *
         * Ken, 5 October 2026 (office-review-obo 3). The correction above had
         * no holder or status gate: a colleague refused Approve on a case held
         * by another officer could still rewrite its answers, and the office
         * could rewrite the sheet behind a certificate it had already issued.
         *
         * "Holds" is the reading `authorizeHolder` and the review page's
         * `can_act` already give it: held by this officer, or by nobody yet.
         * The issuance dates are not answers and stay open as they always were.
         */
        if (array_diff_key($corrected, array_flip(self::OFFICER_KEYS)) !== []) {
            $reviews = $application->assignments()->where('department_id', $user->department_id)->get();
            /*
             * Assigned to this officer, not merely unclaimed (client, 20
             * October 2026 — see BusinessController::officerUpdate).
             */
            abort_unless(
                $reviews->contains(fn ($review) => $review->officer_user_id === $user->id),
                403,
                $reviews->contains(fn ($review) => $review->officer_user_id !== null)
                    ? 'This filing is with another officer. Only the Super Administrator can move it.'
                    : 'Assign this filing to yourself before editing it.'
            );
            abort_if(
                $application->permitTypes()
                    ->where('permit_types.id', $permitType->id)
                    ->wherePivot('status', ClearanceStatus::Approved->value)
                    ->exists(),
                422,
                'This permit has been issued, so the answers on its sheet can no longer be changed.'
            );
        }

        $formData = OfficeFormAnswers::derive($application, $permitType->code, $formData);

        $form = ApplicationOfficeForm::updateOrCreate(
            ['application_id' => $application->id, 'permit_type_id' => $permitType->id],
            ['form_data' => $formData]
        );
        Audit::log('office_form.saved', $form);
        if ($corrected !== []) {
            Audit::log('office_form.corrected_by_office', $form, [
                'department_id' => $user->department_id,
                'fields' => $corrected,
                ...($reason !== '' ? ['reason' => $reason] : []),
            ]);
            // The owner hears of a clerical fix to their answers; the
            // office's own dates are not their answers and say nothing.
            $clericalLabels = collect(array_keys($corrected))
                ->filter(fn ($key) => OfficerEditRules::sheetGroup($permitType->code, $key) === 'clerical')
                ->map(fn ($key) => OfficerEditRules::label($key))
                ->values()
                ->all();
            if ($clericalLabels !== []) {
                app(NotificationService::class)->correctedByOffice(
                    $application,
                    (string) $user->department?->code,
                    $clericalLabels,
                    $reason,
                );
            }
        }

        /*
         * ── Saving is not submitting. Completing is. ──────────────────────────
         *
         * Saving used to submit outright, and that was one act too few. The Save
         * button was disabled while anything required was missing, so a
         * half-filled sheet could not be saved at all — and nothing on this
         * stage autosaves, so leaving the page lost the typing. Making the CEC
         * sheet blocking on 8 September turned that from a corner into the
         * ordinary case: Owner's Address and the certification are required, so
         * the first CEC form anybody opened was unsaveable until it was
         * finished in one sitting.
         *
         * So the client says which it is doing. `submit` is true only when
         * `officeFormMissing` reports nothing outstanding — the rule lives in
         * the browser beside the sheet it describes and has no PHP counterpart
         * to re-check against, which is why this trusts the flag. It is a weak
         * guarantee and a deliberate one: a forced `submit` on a half-filled
         * sheet is returned by the office, exactly as a badly-filled one would
         * be, and that is a much smaller cost than the alternative it replaces.
         *
         * Owner only. An officer recording issuance dates writes to the same row
         * through the same endpoint, and their save must not be read as the
         * applicant handing the sheet in.
         *
         * The service is idempotent and refuses anything past ForApproval, so
         * re-saving a submitted sheet does not re-notify an office or move a
         * permit that has already been accepted.
         */
        if ($isOwner && $request->boolean('submit')) {
            app(WorkflowService::class)->submitClearanceForm($application, $permitType);
        }

        return response()->json([
            'data' => [
                'permit_type_code' => $permitType->code,
                'form_data' => $form->form_data,
            ],
        ]);
    }

    /**
     * When the applicant may still write a sheet. TWO windows, not one.
     *
     * The first is the filing being theirs: a draft they have not sent, or a
     * filing an office has returned to them.
     *
     * The second is the clearance stage, and it is the one that is easy to
     * delete by accident. Clearances are applied for AFTER the first payment
     * (docs/clearances-after-payment.md), so the filing is already under review
     * — or for inspection, or approved — at the moment its office sheet first
     * becomes reachable. Without this window every clearance form would open
     * read-only the instant it appeared, and the applicant would be billed for
     * a clearance whose form they could never fill in.
     *
     * It closes when THAT office signs off, and not when the filing moves.
     * `completed` on the clearance's own assignment is the office saying it has
     * read the sheet and accepted it; letting the applicant rewrite it
     * afterwards would leave the register holding answers no officer approved,
     * under an approval that names them. Every other assignment state leaves it
     * open, `returned` deliberately included — an office asking for a
     * correction is the clearest possible case for the form being editable.
     *
     * Per SHEET rather than per filing, because the six clearances move
     * independently: City Health completing its review must not freeze the
     * market sheet the applicant applied for an hour ago.
     */
    private function ownerMayEdit(Application $application, PermitType $permitType): bool
    {
        if (in_array($application->status, [ApplicationStatus::Draft, ApplicationStatus::Returned], true)) {
            return true;
        }

        // A closed filing takes nothing more, whatever its assignments say.
        if (in_array($application->status, [ApplicationStatus::Rejected, ApplicationStatus::Cancelled], true)) {
            return false;
        }

        /*
         * ── The permit's own status decides, not the office's assignment ─────
         *
         * This looked for an assignment on the issuing office and allowed the
         * save while it was open. That worked only because Apply routed the
         * office immediately — and once Apply stopped doing that (see
         * `WorkflowService::startClearance`), there was no assignment at the
         * one moment the applicant most needs to write: filling in the form
         * they have just opened. The save would have been refused with "this
         * form can no longer be edited", which is the exact error the client
         * hit from the other direction on 8 September 2026.
         *
         * So it asks the permit instead. The applicant owns the sheet while the
         * office has not yet accepted it — NotStarted (opened, not submitted),
         * ForApproval (submitted, not yet read) and Returned (sent back to fix)
         * — and loses it the moment the office moves it on, which is the same
         * line `ClearanceController::storeHeld` draws for swapping the evidence.
         *
         * A permit with no pivot row at all is one this filing does not carry;
         * `upsert` has already refused that above, so `null` here means a race
         * rather than a state and is answered conservatively.
         */
        $row = $application->permitTypes
            ->firstWhere('id', $permitType->id)?->pivot
            ?? $application->permitTypes()->where('permit_types.id', $permitType->id)->first()?->pivot;

        /*
         * ── ForApproval came OFF this list on 9 September 2026 ───────────────
         *
         * It was here on the reasoning that the office had not opened the sheet
         * yet, so correcting a typo before anybody read it cost nothing. The
         * client overruled it, and their rule is the simpler one: "We do not
         * promote any editing of forms once submitted."
         *
         * That is a defensible line and arguably the safer one. An office that
         * has the sheet may read it at any moment, and a form that changes
         * under a reviewer mid-read is worse than an applicant having to ask
         * for it back — which they can, through Messages, and the office
         * returning it puts the permit at `Returned` and the sheet back in
         * their hands.
         *
         * So three states are the applicant's: NotStarted, where they are
         * still filling it in; Returned, where an office has handed it back
         * for exactly that purpose; and Rejected.
         *
         * Rejected joined them on 24 September 2026, and it is the same
         * argument as Returned rather than a loosening. A refused permit is
         * finished as far as the office is concerned — it has ruled, and the
         * applicant's only move is to apply again, which is the route out of
         * a suspended business permit. Applying again with the sheet still
         * locked would open a form they could not type in, which is the exact
         * dead end this method was rewritten to remove.
         */
        return $row !== null && in_array($row->status, [
            ClearanceStatus::NotStarted,
            ClearanceStatus::Returned,
            ClearanceStatus::Rejected,
        ], true);
    }

    /**
     * May this reader see this particular office's sheet? (checklist item 111)
     *
     * The RULE is `ApplicationVisibility::readsOfficeSheet()` and its reasoning
     * is written there. What stays here is the translation from a permit-type
     * CODE — which is what this controller's routes are keyed on — to the
     * issuing department the rule compares against.
     *
     * It used to be both, and that is why the fix leaked: the officer review
     * sheet loads its office forms from `GET /assignments/{id}`, which cannot
     * call a private method on this controller and therefore filtered nothing
     * (SEP-1). Keep the rule shared. If this ever grows a second clause, the
     * clause belongs in ApplicationVisibility, or the two endpoints will
     * disagree again.
     */
    private function readableCode(Request $request, string $code): bool
    {
        return ApplicationVisibility::readsOfficeSheet(
            $request->user(),
            $this->issuingDepartmentId($code),
        );
    }

    /**
     * Which office issues this clearance. Memoised per request because index()
     * asks once per code and upsert() once per call, and the answer is seeded
     * reference data that cannot change inside one request.
     *
     * @var array<string, int|null>
     */
    private array $issuingDepartments = [];

    private function issuingDepartmentId(string $code): ?int
    {
        if (! array_key_exists($code, $this->issuingDepartments)) {
            $this->issuingDepartments[$code] = PermitType::where('code', $code)
                ->value('issuing_department_id');
        }

        return $this->issuingDepartments[$code];
    }

    /** Owner, an office routed this filing, or BPLO/admin (checklist item 56). */
    private function authorizeView(Request $request, Application $application): void
    {
        ApplicationVisibility::authorize(
            $request->user(),
            $application,
            'You may not view this application.'
        );
    }
}
