<?php

namespace App\Support\Ml\Documents;

use App\Support\Glm;
use RuntimeException;

/**
 * Predicts whether an uploaded image can be read: logistic regression over
 * the image measurements (and, when OCR ran, what OCR made of it).
 *
 * Two fits share the class:
 *
 * - `with_ocr`: sharpness, brightness, contrast, size, Tesseract's mean word
 *   confidence and its word count. Used for text documents when OCR ran.
 * - `image_only`: the four image measurements alone. Used for a location
 *   sketch or photo (which is meant to have little text, so a low word count
 *   says nothing against it) and whenever Tesseract is not available.
 *
 * Fitted by penalised (ridge) logistic regression, Newton–Raphson, returning
 * standard errors and p-values with the coefficients, so the report can say
 * which measurement actually drives the prediction rather than only how
 * accurate it is. Features are standardised before fitting, so the
 * coefficients are on one scale and can be compared with each other.
 *
 * ── Why ridge, and not the codebase's Glm::binomial ────────────────────────
 *
 * Glm::binomial was tried first and returned null on the OCR fit. Tesseract's
 * word count separates readable pages from unreadable ones almost perfectly —
 * which is exactly why it is worth having — and under complete separation the
 * unpenalised maximum-likelihood coefficient is infinite, so IRLS never
 * converges. A small L2 penalty (lambda = 1 on standardised features, the
 * intercept unpenalised) gives a finite, stable fit that predicts the same
 * way. Glm itself is left as it is: it is a shared library with its own
 * golden-fixture tests, and its refusal to fit a separated design is correct
 * behaviour for what it was written for. Glm::predict, Glm::auc and
 * Glm::brier are still used to score the fit.
 */
final class ReadabilityModel
{
    public const IMAGE_FEATURES = ['sharpness', 'brightness_distance', 'contrast', 'size'];

    public const OCR_FEATURES = ['sharpness', 'brightness_distance', 'contrast', 'size', 'ocr_confidence', 'ocr_words'];

    /**
     * @param  array<string, array{features: list<string>, means: list<float>, stds: list<float>, coefficients: list<float>}>  $fits
     */
    public function __construct(public readonly array $fits) {}

    /**
     * The model's inputs from raw measurements.
     *
     * Brightness enters as its distance from mid-grey, because both a black
     * photo and a white-out one are unreadable: a straight brightness term
     * could only learn one of the two directions. Sharpness and word count
     * are logged because their scale runs over orders of magnitude.
     *
     * @param  array{sharpness: float, brightness: float, contrast: float, min_side: int}  $quality
     * @param  array{words: int, confidence: float}|null  $ocr
     * @return array<string, float>
     */
    public static function features(array $quality, ?array $ocr): array
    {
        $out = [
            'sharpness' => log(1.0 + $quality['sharpness']),
            'brightness_distance' => abs($quality['brightness'] - 170.0) / 255.0,
            'contrast' => $quality['contrast'] / 255.0,
            'size' => log(max(1, $quality['min_side'])),
        ];
        if ($ocr !== null) {
            $out['ocr_confidence'] = $ocr['confidence'] / 100.0;
            $out['ocr_words'] = log(1.0 + $ocr['words']);
        }

        return $out;
    }

    /**
     * @param  list<array<string, float>>  $rows
     * @param  list<int>  $labels
     * @return array{features: list<string>, means: list<float>, stds: list<float>, coefficients: list<float>, standard_errors: list<float>, p_values: list<float>}|null
     */
    public static function fit(array $rows, array $labels, array $features): ?array
    {
        $means = [];
        $stds = [];
        foreach ($features as $j => $name) {
            $values = array_column($rows, $name);
            $mean = array_sum($values) / count($values);
            $var = array_sum(array_map(fn ($v) => ($v - $mean) ** 2, $values)) / max(1, count($values) - 1);
            $means[$j] = $mean;
            $stds[$j] = sqrt($var) ?: 1.0;
        }

        $matrix = array_map(fn (array $row) => self::designRow($row, $features, $means, $stds), $rows);
        $fit = self::ridgeLogistic($matrix, $labels, 1.0);
        if ($fit === null) {
            return null;
        }

        return [
            'features' => $features,
            'means' => $means,
            'stds' => $stds,
            'coefficients' => $fit['coefficients'],
            'standard_errors' => $fit['standard_errors'],
            'p_values' => $fit['p_values'],
        ];
    }

    /**
     * Penalised logistic regression by Newton–Raphson.
     *
     * Maximises log-likelihood − (lambda / 2)·|beta|², the intercept excluded
     * from the penalty. Each step solves (X'WX + lambda·P)·delta = X'(y − mu) − lambda·P·beta,
     * where P is the identity with a zero for the intercept. Standard errors
     * are the square roots of the diagonal of (X'WX + lambda·P)^-1 at the
     * optimum, the usual approximation for a ridge fit.
     *
     * @param  list<list<float>>  $x  design rows, intercept first
     * @param  list<int>  $y
     * @return array{coefficients: list<float>, standard_errors: list<float>, p_values: list<float>}|null
     */
    public static function ridgeLogistic(array $x, array $y, float $lambda): ?array
    {
        $n = count($x);
        if ($n === 0) {
            return null;
        }
        $p = count($x[0]);
        $beta = array_fill(0, $p, 0.0);
        $inverse = null;

        for ($iteration = 0; $iteration < 50; $iteration++) {
            $hessian = array_fill(0, $p, array_fill(0, $p, 0.0));
            $gradient = array_fill(0, $p, 0.0);

            foreach ($x as $i => $row) {
                $eta = 0.0;
                foreach ($row as $j => $v) {
                    $eta += $v * $beta[$j];
                }
                $mu = Glm::logistic($eta);
                $w = $mu * (1.0 - $mu);
                $residual = $y[$i] - $mu;
                for ($j = 0; $j < $p; $j++) {
                    $gradient[$j] += $row[$j] * $residual;
                    for ($k = $j; $k < $p; $k++) {
                        $hessian[$j][$k] += $row[$j] * $row[$k] * $w;
                    }
                }
            }
            for ($j = 0; $j < $p; $j++) {
                for ($k = 0; $k < $j; $k++) {
                    $hessian[$j][$k] = $hessian[$k][$j];
                }
                if ($j > 0) {
                    $hessian[$j][$j] += $lambda;
                    $gradient[$j] -= $lambda * $beta[$j];
                }
            }

            $inverse = self::invert($hessian);
            if ($inverse === null) {
                return null;
            }
            $change = 0.0;
            for ($j = 0; $j < $p; $j++) {
                $delta = 0.0;
                for ($k = 0; $k < $p; $k++) {
                    $delta += $inverse[$j][$k] * $gradient[$k];
                }
                $beta[$j] += $delta;
                $change = max($change, abs($delta));
            }
            if ($change < 1.0e-8) {
                break;
            }
        }

        $se = [];
        $pValues = [];
        foreach ($beta as $j => $b) {
            $se[$j] = sqrt(max(0.0, $inverse[$j][$j]));
            $z = $se[$j] > 0 ? abs($b / $se[$j]) : 0.0;
            $pValues[$j] = 2.0 * (1.0 - self::normalCdf($z));
        }

        return ['coefficients' => $beta, 'standard_errors' => $se, 'p_values' => $pValues];
    }

    /** Gauss–Jordan inverse with partial pivoting; null when singular. */
    private static function invert(array $a): ?array
    {
        $n = count($a);
        $inv = [];
        for ($i = 0; $i < $n; $i++) {
            $inv[$i] = array_fill(0, $n, 0.0);
            $inv[$i][$i] = 1.0;
        }
        for ($col = 0; $col < $n; $col++) {
            $pivot = $col;
            for ($r = $col + 1; $r < $n; $r++) {
                if (abs($a[$r][$col]) > abs($a[$pivot][$col])) {
                    $pivot = $r;
                }
            }
            if (abs($a[$pivot][$col]) < 1.0e-12) {
                return null;
            }
            [$a[$col], $a[$pivot]] = [$a[$pivot], $a[$col]];
            [$inv[$col], $inv[$pivot]] = [$inv[$pivot], $inv[$col]];
            $d = $a[$col][$col];
            for ($k = 0; $k < $n; $k++) {
                $a[$col][$k] /= $d;
                $inv[$col][$k] /= $d;
            }
            for ($r = 0; $r < $n; $r++) {
                if ($r !== $col && $a[$r][$col] != 0.0) {
                    $f = $a[$r][$col];
                    for ($k = 0; $k < $n; $k++) {
                        $a[$r][$k] -= $f * $a[$col][$k];
                        $inv[$r][$k] -= $f * $inv[$col][$k];
                    }
                }
            }
        }

        return $inv;
    }

    /** Standard normal CDF (Abramowitz & Stegun 7.1.26 via erf). */
    private static function normalCdf(float $z): float
    {
        $t = 1.0 / (1.0 + 0.3275911 * abs($z) / M_SQRT2);
        $poly = $t * (0.254829592 + $t * (-0.284496736 + $t * (1.421413741 + $t * (-1.453152027 + $t * 1.061405429))));
        $erf = 1.0 - $poly * exp(-($z * $z) / 2.0);

        return 0.5 * (1.0 + ($z >= 0 ? $erf : -$erf));
    }

    /** Probability that the image is readable, under the named fit. */
    public function probability(array $featureValues, string $fit): float
    {
        $f = $this->fits[$fit] ?? throw new RuntimeException("No readability fit named {$fit}.");
        $row = self::designRow($featureValues, $f['features'], $f['means'], $f['stds']);

        return Glm::predict([$row], $f['coefficients'])[0];
    }

    /** @return list<float> intercept first, then standardised features */
    private static function designRow(array $row, array $features, array $means, array $stds): array
    {
        $out = [1.0];
        foreach ($features as $j => $name) {
            $out[] = (($row[$name] ?? 0.0) - $means[$j]) / $stds[$j];
        }

        return $out;
    }

    public static function path(): string
    {
        return resource_path('ml/readability.json');
    }

    public function save(string $path, array $meta = []): void
    {
        file_put_contents($path, json_encode(['meta' => $meta, 'fits' => $this->fits], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
    }

    public static function load(string $path): self
    {
        $raw = @file_get_contents($path);
        if ($raw === false) {
            throw new RuntimeException("Readability model {$path} is missing; run ml:train-documents.");
        }

        return new self(json_decode($raw, true, 512, JSON_THROW_ON_ERROR)['fits']);
    }
}
