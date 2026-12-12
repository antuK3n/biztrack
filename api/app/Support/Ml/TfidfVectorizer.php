<?php

namespace App\Support\Ml;

/**
 * TF-IDF: each feature weighted by how often it appears in this text and how
 * rare it is across all of them.
 *
 * A word that appears in every description ("store", "shop") says little about
 * which trade a description belongs to; a word that appears in a few ("bigas",
 * "vulcanizing") says a lot. Inverse document frequency is that intuition as a
 * number, and it is learned from the training set only — the vectorizer is
 * fitted on the training split and then frozen, so nothing about the test
 * split leaks into the weights the model is judged with.
 *
 * Vectors are sparse (feature index => weight) and L2-normalised, so a long
 * description and a short one land on the same scale.
 */
final class TfidfVectorizer
{
    /** @var array<string, int> feature name => column index */
    private array $vocabulary = [];

    /** @var list<float> column index => inverse document frequency */
    private array $idf = [];

    /**
     * @param  array{bigrams?: bool, char_min?: int, char_max?: int, min_df?: int, max_features?: int, sublinear_tf?: bool}  $options
     */
    public function __construct(private array $options = []) {}

    /** @param list<string> $texts */
    public function fit(array $texts): self
    {
        $minDf = $this->options['min_df'] ?? 2;
        $maxFeatures = $this->options['max_features'] ?? 20000;

        $df = [];
        foreach ($texts as $text) {
            foreach (array_keys(TextFeatures::counts($text, $this->options)) as $feature) {
                $df[$feature] = ($df[$feature] ?? 0) + 1;
            }
        }

        $df = array_filter($df, fn (int $count) => $count >= $minDf);

        /*
         * The most widespread features are kept when the cap bites. Ties are
         * broken by name so two fits on the same data build the same
         * vocabulary in the same order — a model file that changes when
         * nothing changed would make every retrain look like a new model.
         */
        uksort($df, fn ($a, $b) => [$df[$b], $a] <=> [$df[$a], $b]);
        $df = array_slice($df, 0, $maxFeatures, true);

        $n = count($texts);
        $this->vocabulary = [];
        $this->idf = [];
        $index = 0;
        foreach ($df as $feature => $count) {
            $this->vocabulary[$feature] = $index;
            // The smoothed form: no feature gets an idf of zero, and none divides by zero.
            $this->idf[$index] = log((1 + $n) / (1 + $count)) + 1.0;
            $index++;
        }

        return $this;
    }

    /** @return array<int, float> */
    public function transform(string $text): array
    {
        $sublinear = $this->options['sublinear_tf'] ?? true;
        $vector = [];

        foreach (TextFeatures::counts($text, $this->options) as $feature => $count) {
            $column = $this->vocabulary[$feature] ?? null;
            if ($column === null) {
                continue;
            }
            $tf = $sublinear ? 1.0 + log($count) : (float) $count;
            $vector[$column] = $tf * $this->idf[$column];
        }

        $norm = sqrt(array_sum(array_map(fn (float $v) => $v * $v, $vector)));
        if ($norm > 0) {
            foreach ($vector as $column => $value) {
                $vector[$column] = $value / $norm;
            }
        }

        return $vector;
    }

    public function size(): int
    {
        return count($this->vocabulary);
    }

    /** @return array<string, mixed> */
    public function toArray(): array
    {
        return [
            'options' => $this->options,
            'vocabulary' => array_keys($this->vocabulary),
            'idf' => array_map(fn (float $v) => round($v, 6), $this->idf),
        ];
    }

    /** @param array<string, mixed> $data */
    public static function fromArray(array $data): self
    {
        $vectorizer = new self($data['options'] ?? []);
        $vectorizer->vocabulary = array_flip($data['vocabulary']);
        $vectorizer->idf = array_map('floatval', $data['idf']);

        return $vectorizer;
    }
}
