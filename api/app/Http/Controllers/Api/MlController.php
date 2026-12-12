<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Resources\DocumentResource;
use App\Models\ApplicationDocument;
use App\Models\PsicCode;
use App\Support\Audit;
use App\Support\Ml\Psic\PsicSuggester;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The two machine-learning features' own endpoints.
 *
 * - GET  psic-suggestions?q=…  the Smart Business Classification Assistant
 * - POST documents/{document}/keep  the applicant keeps a file the
 *   Automated Document Verification flagged
 *
 * The verification itself has no endpoint of its own: it runs inside the
 * upload, so a file cannot reach an office without having been checked.
 */
class MlController extends Controller
{
    /** Codes below this probability are not offered: a guess, not a suggestion. */
    private const MIN_CONFIDENCE = 0.05;

    public function psicSuggestions(Request $request, PsicSuggester $suggester): JsonResponse
    {
        $data = $request->validate([
            'q' => ['required', 'string', 'min:3', 'max:200'],
        ]);

        if (! config('ml.psic_suggestions', true)) {
            return response()->json(['data' => []]);
        }

        $suggestions = array_values(array_filter(
            $suggester->suggest($data['q'], 3),
            fn (array $s) => $s['probability'] >= self::MIN_CONFIDENCE,
        ));

        /*
         * Answered as reference rows the picker already knows how to draw,
         * plus the model's confidence. A code the model knows but the register
         * no longer lists (removed from the reference data) is dropped rather
         * than offered as a choice the form would refuse.
         */
        $rows = PsicCode::whereIn('code', array_column($suggestions, 'code'))->get()->keyBy('code');

        return response()->json([
            'data' => array_values(array_filter(array_map(function (array $s) use ($rows) {
                $row = $rows->get($s['code']);

                return $row === null ? null : [
                    'id' => $row->id,
                    'code' => $row->code,
                    'title' => $row->title,
                    'category' => $row->category,
                    'confidence' => round($s['probability'], 3),
                ];
            }, $suggestions))),
        ]);
    }

    /**
     * The applicant read the warning and keeps the file anyway.
     *
     * Recorded, not hidden: the officer sees that the file was flagged AND
     * that the applicant chose to send it, which is different from a flag the
     * applicant never saw.
     */
    public function keepDocument(Request $request, ApplicationDocument $document): JsonResponse
    {
        $document->loadMissing('application', 'documentType');
        abort_unless(
            $document->application !== null && $document->application->applicant_user_id === $request->user()->id,
            403,
            'This file is not yours.'
        );

        $check = $document->document_check;
        abort_unless(is_array($check) && ($check['status'] ?? null) === 'warn', 422, 'This file has no warning to keep it past.');

        if (($check['kept_at'] ?? null) === null) {
            $check['kept_at'] = now()->toIso8601String();
            $document->forceFill(['document_check' => $check])->save();
            Audit::log('document.check_kept', $document, ['issues' => array_column($check['issues'] ?? [], 'code')]);
        }

        return response()->json(['data' => new DocumentResource($document)]);
    }
}
