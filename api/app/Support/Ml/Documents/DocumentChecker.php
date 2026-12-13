<?php

namespace App\Support\Ml\Documents;

use App\Support\Ml\TextFeatures;
use App\Support\Ml\TextModel;
use Illuminate\Support\Facades\Process;
use Smalot\PdfParser\Parser;
use Throwable;

/**
 * Automated Document Verification: one uploaded file in, a verdict out.
 *
 * Two questions, answered by two trained models:
 *
 *  1. Can it be read? — ReadabilityModel, over sharpness, brightness,
 *     contrast and size, and over what OCR made of it when OCR ran.
 *  2. Is it the document this slot asks for? — the document-kind text
 *     classifier, over the text OCR (or a PDF's own text layer) recovered,
 *     compared with ExpectedDocumentKinds for the slot.
 *
 * ── It warns; it never refuses ─────────────────────────────────────────────
 *
 * The verdict is stored beside the file and shown to the applicant, who can
 * replace the file or keep it. The upload has already succeeded by the time
 * this runs, and nothing here can undo it: a model that is wrong one time in
 * ten must not be allowed to block a real document one time in ten. The
 * officer reviewing the filing sees the same verdict and whether the
 * applicant chose to keep the file, and decides.
 *
 * ── What it will not judge ─────────────────────────────────────────────────
 *
 * - An unreadable file is not also called the wrong document: if the text
 *   could not be read, the kind was guessed from noise.
 * - A file in which OCR finds no text at all is not called blurry either.
 *   The readability model's label is "Tesseract recovered at least half the
 *   words", so a picture with no words in it scores as unreadable however
 *   sharp it is: a clear desktop wallpaper uploaded as a DTI certificate was
 *   told it was "too blurry, dark or small", which sent the applicant to
 *   retake a photo of the wrong file. At NO_TEXT_MAX_WORDS words or fewer it
 *   gets its own issue, `no_text`, which names both causes (a blank or wrong file, or a
 *   page too damaged for a single word to come back) and lets the applicant
 *   tell which. Sketch and photo slots are exempt: no text is what they hold.
 * - A slot with no expected kind gets the readability check only.
 * - A scanned PDF with no text layer is checked only if pdftoppm can turn its
 *   first page into an image; otherwise the verdict is "not checked", which
 *   says nothing against the file.
 */
final class DocumentChecker
{
    /**
     * document-check-2: `no_text` split from `unreadable` (a file with no
     * words in it is no longer called blurry). Verdicts stored under -1 keep
     * the meaning they had when they were made.
     */
    public const VERSION = 'document-check-2';

    /** Below this probability the file is called hard to read. */
    public const READABLE_THRESHOLD = 0.5;

    /** The kind classifier must be at least this sure before it calls a file the wrong document. */
    public const MISMATCH_CONFIDENCE = 0.6;

    private const MIN_WORDS_FOR_KIND = 8;

    /**
     * At most this many words from OCR and the file is said to have no text.
     *
     * Counted as TextFeatures::words (letters or digits, two or more
     * characters), so a stray "|" or "a" Tesseract makes of an edge is not a
     * word. Chosen from what Tesseract 5.5 read on 13 December 2026:
     *
     * - no text at all: the wallpaper uploaded to the DTI slot (3840x2160),
     *   12 macOS desktop photos and graphics (356 px thumbnails, one also
     *   scaled up to 1424 px) and 3 drawn images (noise, gradient, shapes)
     *   all came back with 0 words, sharp or not;
     * - text, read badly: the blurry DTI sample came back with 18 garbled
     *   words; of 270 damaged pages from the training generator (seed 11),
     *   the 179 Tesseract could read had 8 words or more, and of the 91 it
     *   could not, 80 had 0, one had 2 and the rest 12 or more.
     *
     * So 1: a page that gave back even two real words had text on it and
     * keeps the "hard to read" warning. The 80 damaged pages that gave back
     * nothing get `no_text`, which is still true of them and still tells the
     * applicant to upload a clearer photo or scan.
     */
    public const NO_TEXT_MAX_WORDS = 1;

    private static ?TextModel $kindModel = null;

    private static ?ReadabilityModel $readability = null;

    private static bool $loadFailed = false;

    public function __construct(private OcrEngine $ocr) {}

    public static function kindModelPath(): string
    {
        return resource_path('ml/document-kind-classifier.json.gz');
    }

    /**
     * @return array<string, mixed> always a verdict; status "not_checked" when it could say nothing
     */
    public function check(string $path, ?string $mime, ?string $documentTypeCode, string $requirementName): array
    {
        $expected = ExpectedDocumentKinds::for($documentTypeCode);
        $verdict = [
            'version' => self::VERSION,
            'status' => 'not_checked',
            'readable' => null,
            'kind' => null,
            'expected' => $expected,
            'issues' => [],
            'checked_at' => now()->toIso8601String(),
            'kept_at' => null,
        ];

        if (! self::loadModels()) {
            return $verdict;
        }

        $isPdf = str_contains(strtolower((string) $mime), 'pdf') || str_ends_with(strtolower($path), '.pdf');
        $text = null;
        $words = 0;
        $ocr = null;
        $temporary = null;

        try {
            if ($isPdf) {
                $layer = $this->pdfText($path);
                if ($layer !== null && count(TextFeatures::words($layer)) >= 15) {
                    // A PDF with a real text layer was produced digitally:
                    // it is readable by construction.
                    $text = $layer;
                    $words = count(TextFeatures::words($layer));
                    $verdict['readable'] = ['probability' => 1.0, 'source' => 'text_layer'];
                } else {
                    $temporary = $this->rasterizeFirstPage($path);
                    if ($temporary === null) {
                        return $verdict;
                    }
                    $path = $temporary;
                }
            }

            if ($verdict['readable'] === null) {
                $quality = ImageQuality::measure($path);
                if ($quality === null) {
                    return $verdict;
                }

                $photoSlot = $expected === ['sketch_or_photo'];
                $ocr = $this->ocr->read($this->ocrCopy($path, $quality));
                if ($ocr !== null) {
                    $text = $ocr['text'];
                    $words = $ocr['words'];
                }

                // A sketch or photo is meant to carry little text, so OCR
                // cannot speak to its readability; judge the image alone.
                $fit = ($ocr === null || $photoSlot) ? 'image_only' : 'with_ocr';
                $p = self::$readability->probability(ReadabilityModel::features($quality, $fit === 'with_ocr' ? $ocr : null), $fit);
                $verdict['readable'] = ['probability' => round($p, 4), 'source' => $fit === 'with_ocr' ? 'ocr' : 'image'];
            }

            $readable = $verdict['readable']['probability'] >= self::READABLE_THRESHOLD;

            // Only when OCR actually ran: without it, "no words" would mean
            // "not looked at", and the image-only verdict stands as before.
            $noText = $ocr !== null
                && $expected !== null && $expected !== ['sketch_or_photo']
                && count(TextFeatures::words($text ?? '')) <= self::NO_TEXT_MAX_WORDS;

            if ($noText) {
                $verdict['issues'][] = [
                    'code' => 'no_text',
                    'message' => 'We could not find any text in this file. If it is your '.$requirementName.', upload a clearer photo or scan. If it is not, check that you picked the right file.',
                ];
            } elseif (! $readable) {
                $verdict['issues'][] = [
                    'code' => 'unreadable',
                    'message' => 'This file may be too blurry, dark or small for the office to read. Upload a clearer photo or scan if you can.',
                ];
            }

            if ($readable && ! $noText && $text !== null) {
                $verdict['kind'] = $this->kind($text, $words);
                $mismatch = $this->mismatch($verdict['kind'], $expected, $words);
                if ($mismatch) {
                    $verdict['issues'][] = [
                        'code' => 'wrong_document',
                        'message' => 'This looks like '.DocumentSamples::LABELS[$verdict['kind']['predicted']].', not the '.$requirementName.'. Check that you picked the right file.',
                    ];
                }
            }

            $verdict['status'] = $verdict['issues'] === [] ? 'ok' : 'warn';

            return $verdict;
        } catch (Throwable $e) {
            report($e);

            return $verdict;
        } finally {
            if ($temporary !== null) {
                @unlink($temporary);
            }
        }
    }

    /** @return array{predicted: string, probability: float, words: int} */
    private function kind(string $text, int $words): array
    {
        if ($words < self::MIN_WORDS_FOR_KIND) {
            // A clear image with almost no text is a photo or a sketch,
            // whatever a classifier would make of three stray words.
            return ['predicted' => 'sketch_or_photo', 'probability' => 1.0, 'words' => $words];
        }

        $top = self::$kindModel->rank($text, 1)[0] ?? null;

        return $top === null
            ? ['predicted' => 'other', 'probability' => 0.0, 'words' => $words]
            : ['predicted' => $top['label'], 'probability' => round($top['probability'], 4), 'words' => $words];
    }

    private function mismatch(array $kind, ?array $expected, int $words): bool
    {
        if ($expected === null || in_array($kind['predicted'], $expected, true)) {
            return false;
        }

        if ($expected === ['sketch_or_photo']) {
            // A sketch with street names and labels has words too; only a
            // page that reads clearly as a document is called wrong here.
            return $words >= 25 && $kind['predicted'] !== 'other' && $kind['probability'] >= 0.75;
        }

        return $kind['probability'] >= self::MISMATCH_CONFIDENCE;
    }

    private function pdfText(string $path): ?string
    {
        try {
            return (new Parser)->parseFile($path)->getText();
        } catch (Throwable) {
            return null;
        }
    }

    /** First page of a scanned PDF as a PNG, if pdftoppm is installed. */
    private function rasterizeFirstPage(string $path): ?string
    {
        $binary = null;
        foreach (['/opt/homebrew/bin/pdftoppm', '/usr/local/bin/pdftoppm', '/usr/bin/pdftoppm'] as $candidate) {
            if (is_executable($candidate)) {
                $binary = $candidate;
                break;
            }
        }
        if ($binary === null) {
            return null;
        }

        $base = tempnam(sys_get_temp_dir(), 'doccheck');
        @unlink($base);
        $result = Process::timeout(20)->run([$binary, '-f', '1', '-l', '1', '-r', '150', '-png', '-singlefile', $path, $base]);

        return $result->successful() && is_file($base.'.png') ? $base.'.png' : null;
    }

    /**
     * Tesseract on a 12 MP phone photo takes several seconds and reads no
     * better than on the same photo at 2000 px. The copy is made only when
     * the original is larger; otherwise the original is read directly.
     */
    private function ocrCopy(string $path, array $quality): string
    {
        $longest = max($quality['width'], $quality['height']);
        if ($longest <= 2000) {
            return $path;
        }

        $image = ImageQuality::open($path);
        if ($image === null) {
            return $path;
        }
        $scale = 2000 / $longest;
        $small = imagescale($image, (int) ($quality['width'] * $scale), (int) ($quality['height'] * $scale));
        imagedestroy($image);
        $copy = tempnam(sys_get_temp_dir(), 'dococr').'.png';
        imagepng($small, $copy);
        imagedestroy($small);
        register_shutdown_function(fn () => @unlink($copy));

        return $copy;
    }

    private static function loadModels(): bool
    {
        if (self::$kindModel !== null && self::$readability !== null) {
            return true;
        }
        if (self::$loadFailed) {
            return false;
        }

        try {
            self::$kindModel = TextModel::load(self::kindModelPath());
            self::$readability = ReadabilityModel::load(ReadabilityModel::path());

            return true;
        } catch (Throwable $e) {
            report($e);
            self::$loadFailed = true;

            return false;
        }
    }

    public static function reset(): void
    {
        self::$kindModel = null;
        self::$readability = null;
        self::$loadFailed = false;
    }
}
