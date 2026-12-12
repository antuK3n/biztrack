<?php

use App\Models\Business;
use App\Models\DocumentType;
use App\Models\PermitType;
use App\Models\User;
use App\Support\Ml\Documents\DocumentChecker;
use App\Support\Ml\Documents\DocumentRenderer;
use App\Support\Ml\Documents\DocumentSamples;
use App\Support\Ml\Documents\OcrEngine;
use App\Support\Ml\SeededRandom;
use App\Support\Ml\TextFeatures;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;

/*
 * Automated Document Verification, through the real upload door, with the
 * committed models. OCR is faked — the suite must not depend on Tesseract
 * being installed or on its version — but the images are real PNGs drawn
 * with GD, not UploadedFile::fake() files, which are empty and would make
 * every image measurement zero (AGENTS.md §7).
 */

final class ScriptedOcr implements OcrEngine
{
    public function __construct(private ?array $answer, private bool $throws = false) {}

    public function read(string $imagePath): ?array
    {
        if ($this->throws) {
            throw new RuntimeException('Tesseract crashed');
        }

        return $this->answer;
    }
}

function ocrSays(string $text, float $confidence = 92.0): void
{
    app()->instance(OcrEngine::class, new ScriptedOcr([
        'text' => $text,
        'words' => count(TextFeatures::words($text)),
        'confidence' => $confidence,
    ]));
}

function sharpPage(string $text): UploadedFile
{
    $image = DocumentRenderer::render($text, false, new SeededRandom(3));
    $path = tempnam(sys_get_temp_dir(), 'page').'.png';
    imagepng($image, $path);
    imagedestroy($image);

    return new UploadedFile($path, 'scan.png', 'image/png', null, true);
}

function blurredDarkThumbnail(string $text): UploadedFile
{
    $image = DocumentRenderer::render($text, false, new SeededRandom(3));
    for ($i = 0; $i < 25; $i++) {
        imagefilter($image, IMG_FILTER_GAUSSIAN_BLUR);
    }
    imagefilter($image, IMG_FILTER_BRIGHTNESS, -170);
    $small = imagescale($image, 180, 240);
    $path = tempnam(sys_get_temp_dir(), 'page').'.png';
    imagepng($small, $path);
    imagedestroy($image);
    imagedestroy($small);

    return new UploadedFile($path, 'photo.png', 'image/png', null, true);
}

function ownerDraftId(): int
{
    authAs('owner@biztrack.local');
    $business = Business::where('name', "Nena's Sari-Sari Store")->firstOrFail();

    return test()->postJson('/api/v1/applications', [
        'business_id' => $business->id,
        'data_privacy_consent' => true,
        'application_type' => 'new',
        'permit_type_ids' => [PermitType::where('code', 'BUSINESS')->value('id')],
    ])->assertCreated()->json('data.id');
}

function uploadAs(int $applicationId, string $documentCode, UploadedFile $file)
{
    return test()->post("/api/v1/applications/{$applicationId}/documents", [
        'document_type_id' => DocumentType::where('code', $documentCode)->value('id'),
        'file' => $file,
    ], ['Accept' => 'application/json']);
}

beforeEach(function () {
    Storage::fake('local');
    DocumentChecker::reset();
    // Off for the rest of the suite (phpunit.xml), on for these.
    config(['ml.document_check' => true]);
});

it('passes a clear DTI certificate uploaded where the DTI certificate goes', function () {
    $text = DocumentSamples::sample('business_registration', new SeededRandom(8));
    ocrSays($text);

    $check = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', sharpPage($text))
        ->assertCreated()
        ->json('data.document_check');

    expect($check['status'])->toBe('ok')
        ->and($check['issues'])->toBe([])
        ->and($check['kind']['predicted'])->toBe('business_registration');
});

it('warns when a valid ID is uploaded as the DTI certificate, and still accepts the file', function () {
    $text = DocumentSamples::sample('valid_id', new SeededRandom(2));
    ocrSays($text);

    $response = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', sharpPage($text))->assertCreated();
    $check = $response->json('data.document_check');

    expect($check['status'])->toBe('warn')
        ->and(array_column($check['issues'], 'code'))->toBe(['wrong_document'])
        ->and($check['issues'][0]['message'])->toContain('a valid ID');
    $this->assertDatabaseHas('application_documents', ['id' => $response->json('data.id')]);
});

it('warns that a blurred, dark thumbnail may be unreadable, and does not also call it the wrong document', function () {
    app()->instance(OcrEngine::class, new ScriptedOcr(['text' => 'cert', 'words' => 1, 'confidence' => 12.0]));

    $check = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', blurredDarkThumbnail(DocumentSamples::sample('business_registration', new SeededRandom(8))))
        ->assertCreated()
        ->json('data.document_check');

    expect($check['status'])->toBe('warn')
        ->and(array_column($check['issues'], 'code'))->toBe(['unreadable']);
});

it('checks readability only where the slot has no single expected document', function () {
    $text = DocumentSamples::sample('valid_id', new SeededRandom(2));
    ocrSays($text);

    $check = uploadAs(ownerDraftId(), 'SPA_AUTHORIZATION', sharpPage($text))
        ->assertCreated()
        ->json('data.document_check');

    expect($check['expected'])->toBeNull()
        ->and($check['status'])->toBe('ok');
});

it('never fails an upload because the check failed', function () {
    app()->instance(OcrEngine::class, new ScriptedOcr(null, throws: true));

    $check = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', sharpPage('anything'))
        ->assertCreated()
        ->json('data.document_check');

    expect($check['status'])->toBe('not_checked')
        ->and($check['issues'])->toBe([]);
});

it('stores no verdict when the feature is switched off', function () {
    config(['ml.document_check' => false]);
    ocrSays(DocumentSamples::sample('valid_id', new SeededRandom(2)));

    expect(uploadAs(ownerDraftId(), 'DTI_SEC_CDA', sharpPage('x'))->assertCreated()->json('data.document_check'))->toBeNull();
});

it('lets the applicant keep a flagged file, and records that they chose to', function () {
    $text = DocumentSamples::sample('valid_id', new SeededRandom(2));
    ocrSays($text);
    $id = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', sharpPage($text))->assertCreated()->json('data.id');

    $check = $this->postJson("/api/v1/documents/{$id}/keep")->assertOk()->json('data.document_check');

    expect($check['kept_at'])->not->toBeNull()
        ->and($check['status'])->toBe('warn');
    $this->assertDatabaseHas('audit_logs', ['action' => 'document.check_kept']);
});

it('does not let anyone else keep an applicant\'s flagged file', function () {
    $text = DocumentSamples::sample('valid_id', new SeededRandom(2));
    ocrSays($text);
    $id = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', sharpPage($text))->assertCreated()->json('data.id');

    $other = User::whereHas('roles', fn ($q) => $q->where('name', 'business_owner'))
        ->where('email', '!=', 'owner@biztrack.local')->firstOrFail();
    authAs($other->email);

    $this->postJson("/api/v1/documents/{$id}/keep")->assertForbidden();
});

it('refuses to "keep" a file that was never flagged', function () {
    $text = DocumentSamples::sample('business_registration', new SeededRandom(8));
    ocrSays($text);
    $id = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', sharpPage($text))->assertCreated()->json('data.id');

    $this->postJson("/api/v1/documents/{$id}/keep")->assertUnprocessable();
});
