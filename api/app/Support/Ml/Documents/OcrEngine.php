<?php

namespace App\Support\Ml\Documents;

/**
 * Reads the text off an image. Tesseract in the app; a fake in the tests, so
 * the suite neither needs Tesseract installed nor depends on its version.
 */
interface OcrEngine
{
    /**
     * @return array{text: string, words: int, confidence: float}|null null when nothing could be run
     */
    public function read(string $imagePath): ?array;
}
