<?php

namespace App\Support\Ml\Documents;

use App\Support\Ml\SeededRandom;
use GdImage;

/**
 * Training-time only: draws generated document text onto an image and then
 * damages it the ways a phone photo gets damaged.
 *
 * The readability model needs images whose readability is KNOWN. A rendered
 * page is the one image whose every word is known in advance, so after
 * degrading it and running Tesseract we can measure exactly how many words
 * survived — that share is the label. Real uploads can never be labelled that
 * precisely, because nobody knows what text a blurred real photo was supposed
 * to say.
 *
 * Plain text in a plain font on a plain page: no seal, logo, signature or
 * layout of any real document is drawn.
 */
final class DocumentRenderer
{
    public static function font(): string
    {
        return base_path('vendor/dompdf/dompdf/lib/fonts/DejaVuSans.ttf');
    }

    public static function render(string $text, bool $card, SeededRandom $r): GdImage
    {
        [$width, $height, $size] = $card ? [860, 540, 22] : [900, 1200, 20];
        $image = imagecreatetruecolor($width, $height);
        $paper = 236 + $r->int(0, 19);
        imagefill($image, 0, 0, imagecolorallocate($image, $paper, $paper, max(220, $paper - $r->int(0, 12))));
        $inkLevel = $r->int(15, 60);
        $ink = imagecolorallocate($image, $inkLevel, $inkLevel, $inkLevel + 10);

        $margin = 50;
        $maxChars = (int) floor(($width - 2 * $margin) / ($size * 0.58));
        $y = $margin + $size;
        foreach (explode("\n", $text) as $paragraph) {
            foreach (explode("\n", wordwrap($paragraph, $maxChars, "\n", true)) as $line) {
                if ($y > $height - $margin) {
                    break 2;
                }
                imagettftext($image, $size, 0, $margin, $y, $ink, self::font(), $line);
                $y += (int) round($size * 1.7);
            }
        }

        return $image;
    }

    /**
     * Severity 0 leaves a clean scan; 1 is a page nobody could read. Each
     * damage is drawn at a random share of the severity, so two images at one
     * severity fail in different ways, as real photos do.
     */
    public static function degrade(GdImage $image, float $severity, SeededRandom $r): GdImage
    {
        $width = imagesx($image);
        $height = imagesy($image);

        // Resolution lost: scaled down, and half the time back up again (a
        // zoomed screenshot), otherwise left small (a thumbnail).
        $factor = 1.0 - 0.8 * $severity * (0.5 + 0.5 * $r->next());
        if ($factor < 0.98) {
            $small = imagescale($image, max(40, (int) ($width * $factor)), max(30, (int) ($height * $factor)));
            imagedestroy($image);
            $image = $small;
            if ($r->next() < 0.5) {
                $back = imagescale($image, $width, $height);
                imagedestroy($image);
                $image = $back;
            }
        }

        // Out of focus.
        $passes = (int) round($severity * 9 * $r->next());
        for ($i = 0; $i < $passes; $i++) {
            imagefilter($image, IMG_FILTER_GAUSSIAN_BLUR);
        }

        // Too dark or washed out.
        if ($r->next() < 0.6) {
            $shift = (int) round(($r->next() < 0.6 ? -1 : 1) * $severity * (70 + 110 * $r->next()));
            imagefilter($image, IMG_FILTER_BRIGHTNESS, $shift);
        }

        // Flat light: ink and paper drawn together.
        if ($r->next() < 0.6) {
            imagefilter($image, IMG_FILTER_CONTRAST, (int) round($severity * 75 * $r->next()));
        }

        // Sensor noise.
        $dots = (int) ($severity * 0.02 * $r->next() * imagesx($image) * imagesy($image));
        for ($i = 0; $i < $dots; $i++) {
            $g = $r->int(0, 255);
            imagesetpixel($image, $r->int(0, imagesx($image) - 1), $r->int(0, imagesy($image) - 1), imagecolorallocate($image, $g, $g, $g));
        }

        // Held at a slight angle.
        $angle = ($r->next() - 0.5) * 6;
        if (abs($angle) > 0.5) {
            $rotated = imagerotate($image, $angle, imagecolorallocate($image, 240, 240, 240));
            imagedestroy($image);
            $image = $rotated;
        }

        return $image;
    }
}
