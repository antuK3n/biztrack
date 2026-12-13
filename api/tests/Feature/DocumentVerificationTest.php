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

/**
 * Flat colour shapes with sharp edges and not a single letter: the shape of
 * the desktop wallpaper a tester uploaded as a DTI certificate.
 */
function clearPictureWithNoText(): UploadedFile
{
    $image = imagecreatetruecolor(1600, 900);
    imagefill($image, 0, 0, imagecolorallocate($image, 248, 188, 5));
    imagefilledellipse($image, 1150, 150, 1300, 1000, imagecolorallocate($image, 230, 67, 53));
    imagefilledellipse($image, 1500, 900, 1400, 1500, imagecolorallocate($image, 66, 135, 245));
    imagefilledellipse($image, 500, 1000, 1200, 700, imagecolorallocate($image, 52, 168, 83));
    $path = tempnam(sys_get_temp_dir(), 'picture').'.png';
    imagepng($image, $path);
    imagedestroy($image);

    return new UploadedFile($path, 'wallpaper.png', 'image/png', null, true);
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
    // What Tesseract made of the blurry DTI certificate a tester uploaded:
    // text was there, read badly. (One stray word would now be "no text".)
    ocrSays("1 ina Mae\nSeance\nSrnnews eer Rey ema Sten\nSura toa\nole nth Sperber 17.202\nDepartment of Bade and indtry", 34.2);

    $check = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', blurredDarkThumbnail(DocumentSamples::sample('business_registration', new SeededRandom(8))))
        ->assertCreated()
        ->json('data.document_check');

    expect($check['status'])->toBe('warn')
        ->and(array_column($check['issues'], 'code'))->toBe(['unreadable']);
});

it('says it found no text, not that the file is blurry, when a clear picture with no words goes in a document slot', function (string $ocrText) {
    ocrSays($ocrText, $ocrText === '' ? 0.0 : 40.0);

    $check = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', clearPictureWithNoText())
        ->assertCreated()
        ->json('data.document_check');

    expect($check['version'])->toBe('document-check-2')
        ->and($check['status'])->toBe('warn')
        ->and(array_column($check['issues'], 'code'))->toBe(['no_text'])
        ->and($check['issues'][0]['message'])->toBe('We could not find any text in this file. If it is your Proof of Business Registration (DTI / SEC / CDA), upload a clearer photo or scan. If it is not, check that you picked the right file.')
        ->and($check['kind'])->toBeNull();
})->with([
    'no words at all' => [''],
    'one stray word' => ['|| cert —'],
]);

it('keeps calling a blurred document "hard to read" once two or more words come back from it', function () {
    ocrSays('Department Bade', 30.0);

    $check = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', blurredDarkThumbnail(DocumentSamples::sample('business_registration', new SeededRandom(8))))
        ->assertCreated()
        ->json('data.document_check');

    expect(array_column($check['issues'], 'code'))->toBe(['unreadable']);
});

it('never says "no text" where the slot does not ask for a text document', function (string $slot) {
    ocrSays('', 0.0);

    $check = uploadAs(ownerDraftId(), $slot, clearPictureWithNoText())
        ->assertCreated()
        ->json('data.document_check');

    expect(array_column($check['issues'], 'code'))->not->toContain('no_text');
})->with([
    'a sketch or photo slot' => ['LOCATION_SKETCH'],
    'a slot with no expected document' => ['SPA_AUTHORIZATION'],
]);

it('lets the applicant keep a file it found no text in, like any other flagged file', function () {
    ocrSays('', 0.0);
    $id = uploadAs(ownerDraftId(), 'DTI_SEC_CDA', clearPictureWithNoText())->assertCreated()->json('data.id');

    $check = $this->postJson("/api/v1/documents/{$id}/keep")->assertOk()->json('data.document_check');

    expect($check['kept_at'])->not->toBeNull()
        ->and(array_column($check['issues'], 'code'))->toBe(['no_text']);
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
