<?php

namespace App\Support\Ml;

/**
 * Multinomial logistic regression (softmax regression), trained by stochastic
 * gradient descent on sparse TF-IDF rows.
 *
 * Where Naive Bayes counts, this learns: every feature gets a weight per class,
 * nudged after each training row toward the class the row belongs to and away
 * from the ones the model wrongly preferred. It can learn that a feature
 * matters only in combination with the rest of the row's evidence, which Naive
 * Bayes, by assuming features independent, cannot. The price is training time
 * and the need to stop before it memorises the training set — hence L2 weight
 * decay and a fixed, small number of passes chosen on the validation split.
 *
 * ── Why the updates are sparse ─────────────────────────────────────────────
 *
 * A textbook softmax step updates every class's weight for every feature in
 * the row. With 133 trade codes that is most of the work spent moving weights
 * by amounts too small to change any answer. A class whose gradient on this
 * row is below 1e-3 is skipped; early on every class qualifies, and as the
 * model learns, only the few classes still in contention get touched. The
 * result is the same model to the precision that matters, trained in a
 * fraction of the time, in plain PHP.
 *
 * Weights are stored the same way — per feature, only the classes it has a
 * meaningful weight for — and tiny weights are pruned when the model is saved.
 */
final class SoftmaxRegression implements Classifier
{
    /** @var list<string> */
    private array $labels = [];

    /** @var array<int, array<int, float>> feature => (class index => weight) */
    private array $weights = [];

    /** @var list<float> */
    private array $bias = [];

    public function __construct(
        private int $epochs = 12,
        private float $learningRate = 0.5,
        private float $l2 = 1.0e-5,
        private int $seed = 2026,
    ) {}

    public function fit(array $vectors, array $labels, int $vocabularySize): self
    {
        $this->labels = array_values(array_unique($labels));
        sort($this->labels);
        $classOf = array_flip($this->labels);
        $classes = count($this->labels);

        $this->weights = [];
        $this->bias = array_fill(0, $classes, 0.0);

        $order = array_keys($vectors);
        $step = 0;
        $random = new SeededRandom($this->seed);

        for ($epoch = 0; $epoch < $this->epochs; $epoch++) {
            $random->shuffle($order);

            foreach ($order as $i) {
                $vector = $vectors[$i];
                $target = $classOf[$labels[$i]];
                $rate = $this->learningRate / (1.0 + 0.0005 * $step++);

                $probabilities = $this->probabilities($vector);

                foreach ($probabilities as $c => $p) {
                    $gradient = $p - ($c === $target ? 1.0 : 0.0);
                    if (abs($gradient) < 1.0e-3) {
                        continue;
                    }
                    $this->bias[$c] -= $rate * $gradient;
                    foreach ($vector as $feature => $value) {
                        $current = $this->weights[$feature][$c] ?? 0.0;
                        $this->weights[$feature][$c] = $current - $rate * ($gradient * $value + $this->l2 * $current);
                    }
                }
            }
        }

        return $this;
    }

    /**
     * @param  array<int, float>  $vector
     * @return list<float> class index => probability
     */
    private function probabilities(array $vector): array
    {
        $z = $this->bias;
        foreach ($vector as $feature => $value) {
            foreach ($this->weights[$feature] ?? [] as $c => $weight) {
                $z[$c] += $weight * $value;
            }
        }

        $max = max($z);
        $sum = 0.0;
        foreach ($z as $c => $value) {
            $z[$c] = exp($value - $max);
            $sum += $z[$c];
        }
        foreach ($z as $c => $value) {
            $z[$c] = $value / $sum;
        }

        return $z;
    }

    public function scores(array $vector): array
    {
        $out = [];
        foreach ($this->probabilities($vector) as $c => $p) {
            $out[$this->labels[$c]] = $p;
        }
        arsort($out);

        return $out;
    }

    public function labels(): array
    {
        return $this->labels;
    }

    public function toArray(): array
    {
        $weights = [];
        foreach ($this->weights as $feature => $perClass) {
            $kept = [];
            foreach ($perClass as $c => $weight) {
                if (abs($weight) >= 1.0e-4) {
                    $kept[$c] = round($weight, 5);
                }
            }
            if ($kept !== []) {
                $weights[$feature] = $kept;
            }
        }

        return [
            'type' => 'softmax_regression',
            'epochs' => $this->epochs,
            'learning_rate' => $this->learningRate,
            'l2' => $this->l2,
            'labels' => $this->labels,
            'bias' => array_map(fn (float $v) => round($v, 6), $this->bias),
            'weights' => $weights,
        ];
    }

    public static function fromArray(array $data): self
    {
        $model = new self((int) $data['epochs'], (float) $data['learning_rate'], (float) $data['l2']);
        $model->labels = $data['labels'];
        $model->bias = array_map('floatval', $data['bias']);
        $model->weights = [];
        foreach ($data['weights'] as $feature => $perClass) {
            $model->weights[(int) $feature] = array_map('floatval', $perClass);
        }

        return $model;
    }
}
