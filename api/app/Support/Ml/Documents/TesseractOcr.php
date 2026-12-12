<?php

namespace App\Support\Ml\Documents;

use Illuminate\Support\Facades\Process;
use Throwable;

/**
 * Tesseract, the open-source OCR engine, run as a command.
 *
 * Its TSV output is used rather than plain text because it carries a
 * confidence for every word: the mean of those is one of the readability
 * model's strongest features — Tesseract itself knows when it is guessing.
 *
 * Missing binary, timeout or crash all answer null, and the document check
 * falls back to what it can say without text. An upload is never slowed past
 * the timeout or failed because OCR could not run.
 */
final class TesseractOcr implements OcrEngine
{
    private const CANDIDATES = ['/opt/homebrew/bin/tesseract', '/usr/local/bin/tesseract', '/usr/bin/tesseract'];

    public function __construct(private int $timeoutSeconds = 20) {}

    public static function binary(): ?string
    {
        $configured = config('ml.tesseract');
        foreach (array_filter([$configured, ...self::CANDIDATES]) as $path) {
            if (is_string($path) && is_executable($path)) {
                return $path;
            }
        }

        return null;
    }

    public function read(string $imagePath): ?array
    {
        $binary = self::binary();
        if ($binary === null) {
            return null;
        }

        try {
            $result = Process::timeout($this->timeoutSeconds)
                ->run([$binary, $imagePath, 'stdout', '-l', 'eng', '--psm', '3', 'tsv']);
        } catch (Throwable $e) {
            report($e);

            return null;
        }

        if (! $result->successful()) {
            return null;
        }

        $words = [];
        $confidences = [];
        $lines = explode("\n", trim($result->output()));
        array_shift($lines);
        $lastLine = null;
        $text = '';
        foreach ($lines as $line) {
            $cols = explode("\t", $line);
            if (count($cols) < 12) {
                continue;
            }
            $word = trim($cols[11]);
            $conf = (float) $cols[10];
            if ($word === '' || $conf < 0) {
                continue;
            }
            $lineKey = $cols[2].'-'.$cols[3].'-'.$cols[4];
            $text .= ($lastLine !== null && $lineKey !== $lastLine ? "\n" : ($text === '' ? '' : ' ')).$word;
            $lastLine = $lineKey;
            $words[] = $word;
            $confidences[] = $conf;
        }

        return [
            'text' => $text,
            'words' => count($words),
            'confidence' => $confidences === [] ? 0.0 : array_sum($confidences) / count($confidences),
        ];
    }
}
