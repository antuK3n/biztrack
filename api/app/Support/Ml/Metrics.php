<?php

namespace App\Support\Ml;

/**
 * How a classifier is judged: the numbers the ML report quotes.
 *
 * Accuracy alone flatters a model on unbalanced classes, so macro-F1 sits beside
 * it — the F1 of every class averaged with equal weight, so a model that is
 * good at the ten common trades and useless at the rest cannot hide behind the
 * common ones. Top-3 accuracy is reported because the PSIC assistant SHOWS
 * three suggestions: an answer in the second or third place is still one click
 * away for the applicant.
 */
final class Metrics
{
    /**
     * @param  list<string>  $actual
     * @param  list<list<string>>  $ranked  each row's labels, best first
     * @return array{n: int, accuracy: float, top3: float, macro_precision: float, macro_recall: float, macro_f1: float, per_class: array<string, array{precision: float, recall: float, f1: float, support: int}>, confusion: array<string, array<string, int>>}
     */
    public static function evaluate(array $actual, array $ranked): array
    {
        $n = count($actual);
        $correct = 0;
        $top3 = 0;
        $confusion = [];

        foreach ($actual as $i => $truth) {
            $predicted = $ranked[$i][0] ?? '';
            if ($predicted === $truth) {
                $correct++;
            }
            if (in_array($truth, array_slice($ranked[$i], 0, 3), true)) {
                $top3++;
            }
            $confusion[$truth][$predicted] = ($confusion[$truth][$predicted] ?? 0) + 1;
        }

        $labels = array_values(array_unique([...$actual, ...array_map(fn ($r) => $r[0] ?? '', $ranked)]));
        $perClass = [];
        foreach ($labels as $label) {
            if ($label === '') {
                continue;
            }
            $tp = $confusion[$label][$label] ?? 0;
            $support = array_sum($confusion[$label] ?? []);
            $predictedAs = 0;
            foreach ($confusion as $row) {
                $predictedAs += $row[$label] ?? 0;
            }
            $precision = $predictedAs > 0 ? (float) $tp / $predictedAs : 0.0;
            $recall = $support > 0 ? (float) $tp / $support : 0.0;
            $f1 = ($precision + $recall) > 0 ? 2 * $precision * $recall / ($precision + $recall) : 0.0;
            // Only classes that occur in the truth count toward the macro
            // averages; a class the test set never contains has no recall to
            // average and would drag the figure down for a question never asked.
            if ($support > 0) {
                $perClass[$label] = ['precision' => $precision, 'recall' => $recall, 'f1' => $f1, 'support' => $support];
            }
        }

        $count = max(1, count($perClass));

        return [
            'n' => $n,
            // Cast: 4 / 4 is int(1) in PHP, and a report column must not
            // change type depending on whether every row happened to be right.
            'accuracy' => $n > 0 ? (float) $correct / $n : 0.0,
            'top3' => $n > 0 ? (float) $top3 / $n : 0.0,
            'macro_precision' => array_sum(array_column($perClass, 'precision')) / $count,
            'macro_recall' => array_sum(array_column($perClass, 'recall')) / $count,
            'macro_f1' => array_sum(array_column($perClass, 'f1')) / $count,
            'per_class' => $perClass,
            'confusion' => $confusion,
        ];
    }

    /**
     * Split rows into train and test, keeping each class's share the same in both.
     *
     * A plain random split can leave a rare class with no test rows at all, or
     * none to train on. Splitting within each class first guarantees every
     * class is represented on both sides.
     *
     * @template T
     *
     * @param  list<T>  $rows
     * @param  callable(T): string  $labelOf
     * @return array{0: list<T>, 1: list<T>}
     */
    public static function stratifiedSplit(array $rows, callable $labelOf, float $testShare, int $seed): array
    {
        $byClass = [];
        foreach ($rows as $row) {
            $byClass[$labelOf($row)][] = $row;
        }
        ksort($byClass);

        $random = new SeededRandom($seed);
        $train = [];
        $test = [];
        foreach ($byClass as $members) {
            $random->shuffle($members);
            $cut = (int) max(1, round(count($members) * $testShare));
            if (count($members) < 2) {
                $cut = 0;
            }
            foreach ($members as $k => $row) {
                if ($k < $cut) {
                    $test[] = $row;
                } else {
                    $train[] = $row;
                }
            }
        }

        return [$train, $test];
    }
}
