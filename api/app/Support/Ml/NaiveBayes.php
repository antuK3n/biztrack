<?php

namespace App\Support\Ml;

/**
 * Multinomial Naive Bayes over TF-IDF vectors.
 *
 * The classic text classifier and the baseline every text model is measured
 * against: for each class it learns how much of each feature that class's
 * texts carry, then scores a new text by how well its features fit each
 * class's profile. Training is one pass over the data, it needs no tuning
 * beyond the smoothing constant, and it is hard to beat on short texts with
 * little data — exactly the shape of a business description.
 *
 * Stored sparsely: a class only keeps the features its own texts contained.
 * The rest share one smoothed probability per class, computed from that
 * class's total, so the model file grows with the data rather than with
 * classes × vocabulary.
 */
final class NaiveBayes implements Classifier
{
    /** @var list<string> */
    private array $labels = [];

    /** @var list<float> class index => log prior */
    private array $logPrior = [];

    /** @var list<array<int, float>> class index => (feature => summed weight) */
    private array $featureSums = [];

    /** @var list<float> class index => total weight over all features */
    private array $totals = [];

    private int $vocabularySize = 0;

    public function __construct(private float $alpha = 0.1) {}

    public function fit(array $vectors, array $labels, int $vocabularySize): self
    {
        $this->vocabularySize = $vocabularySize;
        $this->labels = array_values(array_unique($labels));
        sort($this->labels);
        $classOf = array_flip($this->labels);

        $classCounts = array_fill(0, count($this->labels), 0);
        $this->featureSums = array_fill(0, count($this->labels), []);
        $this->totals = array_fill(0, count($this->labels), 0.0);

        foreach ($vectors as $i => $vector) {
            $c = $classOf[$labels[$i]];
            $classCounts[$c]++;
            foreach ($vector as $feature => $weight) {
                $this->featureSums[$c][$feature] = ($this->featureSums[$c][$feature] ?? 0.0) + $weight;
                $this->totals[$c] += $weight;
            }
        }

        $n = count($vectors);
        $this->logPrior = array_map(fn (int $count) => log($count / $n), $classCounts);

        return $this;
    }

    public function scores(array $vector): array
    {
        $scores = [];
        foreach ($this->labels as $c => $label) {
            $denominator = log($this->totals[$c] + $this->alpha * $this->vocabularySize);
            $score = $this->logPrior[$c];
            foreach ($vector as $feature => $weight) {
                $score += $weight * (log(($this->featureSums[$c][$feature] ?? 0.0) + $this->alpha) - $denominator);
            }
            $scores[$label] = $score;
        }

        return Softmax::normalize($scores);
    }

    public function labels(): array
    {
        return $this->labels;
    }

    public function toArray(): array
    {
        return [
            'type' => 'naive_bayes',
            'alpha' => $this->alpha,
            'labels' => $this->labels,
            'log_prior' => array_map(fn (float $v) => round($v, 6), $this->logPrior),
            'totals' => array_map(fn (float $v) => round($v, 6), $this->totals),
            'vocabulary_size' => $this->vocabularySize,
            'feature_sums' => array_map(
                fn (array $sums) => array_map(fn (float $v) => round($v, 5), $sums),
                $this->featureSums,
            ),
        ];
    }

    public static function fromArray(array $data): self
    {
        $model = new self((float) $data['alpha']);
        $model->labels = $data['labels'];
        $model->logPrior = array_map('floatval', $data['log_prior']);
        $model->totals = array_map('floatval', $data['totals']);
        $model->vocabularySize = (int) $data['vocabulary_size'];
        $model->featureSums = array_map(
            fn (array $sums) => array_map('floatval', $sums),
            $data['feature_sums'],
        );

        return $model;
    }
}
