<?php

namespace App\Support\Ml\Psic;

use App\Support\Ml\TextModel;
use Throwable;

/**
 * The Smart Business Classification Assistant at request time: a description
 * in, the most likely PSIC codes out.
 *
 * The model is read from disk once per PHP process and kept, because loading
 * it is the slow part (a few megabytes of JSON) and predicting is not.
 *
 * It suggests; it never decides. The applicant still picks the line of
 * business in PsicPicker, and nothing is saved from this class.
 */
final class PsicSuggester
{
    private static ?TextModel $cached = null;

    private static bool $failed = false;

    public static function modelPath(): string
    {
        return resource_path('ml/psic-classifier.json.gz');
    }

    /**
     * @return list<array{code: string, probability: float}>
     */
    public function suggest(string $description, int $k = 3): array
    {
        $model = self::model();
        if ($model === null) {
            return [];
        }

        return array_map(
            fn (array $r) => ['code' => $r['label'], 'probability' => $r['probability']],
            $model->rank($description, $k),
        );
    }

    public static function available(): bool
    {
        return self::model() !== null;
    }

    /** Forget the loaded model, so a test or a retrain is read fresh. */
    public static function reset(): void
    {
        self::$cached = null;
        self::$failed = false;
    }

    private static function model(): ?TextModel
    {
        if (self::$cached !== null || self::$failed) {
            return self::$cached;
        }

        try {
            self::$cached = TextModel::load(self::modelPath());
        } catch (Throwable $e) {
            /*
             * A missing or unreadable model is not an error the applicant
             * should see: the picker's own search still works, it just gets no
             * suggestions. Remembered, so a broken file is not re-read on
             * every keystroke.
             */
            report($e);
            self::$failed = true;
        }

        return self::$cached;
    }
}
