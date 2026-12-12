<?php

namespace App\Support\Ml;

final class Softmax
{
    /**
     * Raw class scores to probabilities that sum to one, highest first.
     *
     * The largest score is subtracted before exponentiating: exp() of a large
     * log-likelihood overflows to INF, and INF/INF is NAN. Subtracting the
     * maximum changes no probability and keeps every exponent at or below 0.
     *
     * @param  array<string, float>  $scores
     * @return array<string, float>
     */
    public static function normalize(array $scores): array
    {
        if ($scores === []) {
            return [];
        }

        $max = max($scores);
        $exp = array_map(fn (float $s) => exp($s - $max), $scores);
        $sum = array_sum($exp);
        $probabilities = array_map(fn (float $e) => $e / $sum, $exp);
        arsort($probabilities);

        return $probabilities;
    }
}
