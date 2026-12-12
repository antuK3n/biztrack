<?php

namespace App\Support\Ml;

/**
 * What the two text models have in common, so training, evaluation and the
 * saved model file treat them the same way.
 */
interface Classifier
{
    /**
     * @param  list<array<int, float>>  $vectors  sparse TF-IDF rows
     * @param  list<string>  $labels  one per row
     */
    public function fit(array $vectors, array $labels, int $vocabularySize): self;

    /**
     * Probability of every class for one row, highest first.
     *
     * @param  array<int, float>  $vector
     * @return array<string, float>
     */
    public function scores(array $vector): array;

    /** @return list<string> */
    public function labels(): array;

    /** @return array<string, mixed> */
    public function toArray(): array;

    /** @param array<string, mixed> $data */
    public static function fromArray(array $data): self;
}
