<?php

namespace App\Support\Ml\Documents;

use App\Models\ApplicationDocument;
use App\Support\Audit;
use Illuminate\Support\Facades\Storage;
use Throwable;

/**
 * Runs the document check on a file that has just been stored, and keeps the
 * verdict on the document row.
 *
 * Called by both upload doors — the business permit requirements
 * (DocumentController) and an office sheet's checklist (OfficeFormController)
 * — after the file is saved, so the upload has already succeeded whatever
 * happens here. Any failure leaves the document with no verdict, which reads
 * as "not checked", never as a warning.
 */
final class UploadVerification
{
    /** @return array<string, mixed>|null the verdict, or null when the check is switched off or failed */
    public static function run(ApplicationDocument $document): ?array
    {
        if (! config('ml.document_check', true)) {
            return null;
        }

        try {
            $document->loadMissing('documentType');
            $verdict = app(DocumentChecker::class)->check(
                Storage::disk('local')->path($document->stored_path),
                $document->mime_type,
                $document->documentType?->code,
                $document->documentType?->name ?? 'requirement',
            );

            $document->forceFill(['document_check' => $verdict])->save();

            if ($verdict['status'] === 'warn') {
                Audit::log('document.check_warned', $document, [
                    'issues' => array_column($verdict['issues'], 'code'),
                    'kind' => $verdict['kind']['predicted'] ?? null,
                ]);
            }

            return $verdict;
        } catch (Throwable $e) {
            report($e);

            return null;
        }
    }
}
