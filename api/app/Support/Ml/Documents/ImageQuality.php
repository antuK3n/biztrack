<?php

namespace App\Support\Ml\Documents;

use GdImage;

/**
 * The measurements the readability model reads off an image, with GD only.
 *
 * - **Sharpness**: the variance of the Laplacian. The Laplacian responds to
 *   edges; a sharp scan has strong edges everywhere text is, so its Laplacian
 *   varies a lot, and a blurred one is smooth and varies little. It is the
 *   standard single-number focus measure (Pech-Pacheco et al., 2000).
 * - **Brightness**: mean grey level. Too dark and the text sinks into the
 *   background; too bright and it washes out.
 * - **Contrast**: the standard deviation of grey levels. A photo taken in poor
 *   light can be neither dark nor bright and still have no separation between
 *   ink and paper.
 * - **Size**: the shorter side in pixels. A thumbnail cannot be read at any
 *   sharpness.
 *
 * Measured on a copy scaled to at most 600 px on its longer side, so a 12 MP
 * phone photo costs the same as a small scan and the sharpness of the two is
 * compared at the same scale.
 */
final class ImageQuality
{
    private const WORK_SIZE = 600;

    /**
     * @return array{sharpness: float, brightness: float, contrast: float, min_side: int, width: int, height: int}|null
     */
    public static function measure(string $path): ?array
    {
        $image = self::open($path);
        if ($image === null) {
            return null;
        }

        $width = imagesx($image);
        $height = imagesy($image);

        $scale = min(1.0, self::WORK_SIZE / max($width, $height));
        $w = max(3, (int) round($width * $scale));
        $h = max(3, (int) round($height * $scale));
        $small = imagescale($image, $w, $h, IMG_BILINEAR_FIXED);
        imagedestroy($image);
        if ($small === false) {
            return null;
        }

        $grey = [];
        $sum = 0.0;
        $sumSq = 0.0;
        for ($y = 0; $y < $h; $y++) {
            $row = [];
            for ($x = 0; $x < $w; $x++) {
                $rgb = imagecolorat($small, $x, $y);
                $v = 0.299 * (($rgb >> 16) & 0xFF) + 0.587 * (($rgb >> 8) & 0xFF) + 0.114 * ($rgb & 0xFF);
                $row[] = $v;
                $sum += $v;
                $sumSq += $v * $v;
            }
            $grey[] = $row;
        }
        imagedestroy($small);

        $n = $w * $h;
        $mean = $sum / $n;
        $std = sqrt(max(0.0, $sumSq / $n - $mean * $mean));

        // 4-neighbour Laplacian over the interior.
        $lapSum = 0.0;
        $lapSq = 0.0;
        $count = 0;
        for ($y = 1; $y < $h - 1; $y++) {
            for ($x = 1; $x < $w - 1; $x++) {
                $l = $grey[$y - 1][$x] + $grey[$y + 1][$x] + $grey[$y][$x - 1] + $grey[$y][$x + 1] - 4 * $grey[$y][$x];
                $lapSum += $l;
                $lapSq += $l * $l;
                $count++;
            }
        }
        $lapMean = $count > 0 ? $lapSum / $count : 0.0;
        $lapVar = $count > 0 ? max(0.0, $lapSq / $count - $lapMean * $lapMean) : 0.0;

        return [
            'sharpness' => $lapVar,
            'brightness' => $mean,
            'contrast' => $std,
            'min_side' => min($width, $height),
            'width' => $width,
            'height' => $height,
        ];
    }

    public static function open(string $path): ?GdImage
    {
        $info = @getimagesize($path);
        if ($info === false) {
            return null;
        }

        $image = match ($info[2]) {
            IMAGETYPE_JPEG => @imagecreatefromjpeg($path),
            IMAGETYPE_PNG => @imagecreatefrompng($path),
            IMAGETYPE_WEBP => function_exists('imagecreatefromwebp') ? @imagecreatefromwebp($path) : false,
            default => false,
        };

        return $image === false ? null : $image;
    }
}
