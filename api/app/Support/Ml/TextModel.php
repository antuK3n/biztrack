<?php

namespace App\Support\Ml;

use RuntimeException;

/**
 * A trained text model as one unit: the vectorizer that turns text into
 * features, the classifier fitted on those features, and the facts about the
 * training run that produced them.
 *
 * Saved as gzipped JSON under api/resources/ml, committed with the code. The
 * app never trains at request time — a model is trained by an artisan command,
 * reviewed through the report it writes, and shipped as a file, so what runs
 * in production is exactly what was evaluated.
 */
final class TextModel
{
    /** @param array<string, mixed> $meta */
    public function __construct(
        public readonly TfidfVectorizer $vectorizer,
        public readonly Classifier $classifier,
        public readonly array $meta = [],
    ) {}

    /**
     * The k most probable labels for one text.
     *
     * @return list<array{label: string, probability: float}>
     */
    public function rank(string $text, int $k = 3): array
    {
        $vector = $this->vectorizer->transform($text);
        if ($vector === []) {
            // No feature the model has ever seen: answering would be a guess
            // dressed as a prediction, so it answers nothing.
            return [];
        }

        $out = [];
        foreach (array_slice($this->classifier->scores($vector), 0, $k, true) as $label => $p) {
            $out[] = ['label' => (string) $label, 'probability' => $p];
        }

        return $out;
    }

    public function save(string $path): void
    {
        $dir = dirname($path);
        if (! is_dir($dir)) {
            mkdir($dir, 0775, true);
        }

        $json = json_encode([
            'meta' => $this->meta,
            'vectorizer' => $this->vectorizer->toArray(),
            'classifier' => $this->classifier->toArray(),
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

        if ($json === false || file_put_contents($path, gzencode($json, 9)) === false) {
            throw new RuntimeException("Could not write model file {$path}.");
        }
    }

    public static function load(string $path): self
    {
        $raw = @file_get_contents($path);
        if ($raw === false) {
            throw new RuntimeException("Model file {$path} is missing; run its ml:train command.");
        }

        $data = json_decode((string) gzdecode($raw), true, 512, JSON_THROW_ON_ERROR);

        $classifier = match ($data['classifier']['type']) {
            'naive_bayes' => NaiveBayes::fromArray($data['classifier']),
            'softmax_regression' => SoftmaxRegression::fromArray($data['classifier']),
            default => throw new RuntimeException('Unknown classifier type '.$data['classifier']['type']),
        };

        return new self(TfidfVectorizer::fromArray($data['vectorizer']), $classifier, $data['meta'] ?? []);
    }
}
