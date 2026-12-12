<?php

namespace App\Console\Commands;

use App\Support\Ml\Classifier;
use App\Support\Ml\Metrics;
use App\Support\Ml\NaiveBayes;
use App\Support\Ml\Psic\PsicDataset;
use App\Support\Ml\Psic\PsicSuggester;
use App\Support\Ml\SoftmaxRegression;
use App\Support\Ml\TextModel;
use App\Support\Ml\TfidfVectorizer;
use Illuminate\Console\Command;

/**
 * Trains, compares and saves the Smart Business Classification Assistant.
 *
 *   php artisan ml:train-psic
 *
 * The procedure, in the order an ML report describes it:
 *
 *  1. Generate the training rows from the phrase list (PsicDataset).
 *  2. Hold out 20% of them, stratified by code, as a VALIDATION split.
 *  3. Fit every candidate — Naive Bayes at four smoothing values, softmax
 *     regression at two training lengths — on the other 80%, and score each
 *     on the validation split.
 *  4. Pick the candidate with the best validation macro-F1. The choice is
 *     made on validation data only; the test set is not looked at to choose.
 *  5. Refit the chosen candidate on ALL generated rows and judge it on
 *     test-descriptions.csv, which no training step ever saw, against the
 *     title-search baseline.
 *  6. Save the model to resources/ml and write the report to docs/ml.
 *
 * The same seed gives the same rows, split, model and numbers, so a reported
 * result can be reproduced by anyone with the repository.
 */
class TrainPsicModel extends Command
{
    protected $signature = 'ml:train-psic
        {--per-code=40 : Generated training rows per PSIC code}
        {--seed=7 : Seed for generation, split and training order}';

    protected $description = 'Train and evaluate the PSIC line-of-business classifier, then save it.';

    private const VECTORIZER = ['bigrams' => true, 'char_min' => 3, 'char_max' => 4, 'min_df' => 2, 'max_features' => 15000];

    public function handle(): int
    {
        $seed = (int) $this->option('seed');
        $codes = require resource_path('ml/psic/codes.php');
        $phrases = require resource_path('ml/psic/phrases.php');

        $rows = PsicDataset::generate($codes, $phrases, (int) $this->option('per-code'), $seed);
        [$train, $validation] = Metrics::stratifiedSplit($rows, fn (array $r) => $r['label'], 0.2, $seed);
        $test = $this->testRows();

        $this->info(sprintf('Rows: %d generated (%d train, %d validation), %d hand-written test descriptions, %d codes.',
            count($rows), count($train), count($validation), count($test), count($codes)));

        $candidates = [
            'Naive Bayes (alpha 0.02)' => fn () => new NaiveBayes(0.02),
            'Naive Bayes (alpha 0.05)' => fn () => new NaiveBayes(0.05),
            'Naive Bayes (alpha 0.1)' => fn () => new NaiveBayes(0.1),
            'Naive Bayes (alpha 0.3)' => fn () => new NaiveBayes(0.3),
            'Softmax regression (8 epochs)' => fn () => new SoftmaxRegression(8, 0.5, 1.0e-5, $seed),
            'Softmax regression (16 epochs)' => fn () => new SoftmaxRegression(16, 0.5, 1.0e-5, $seed),
        ];

        $validationResults = [];
        foreach ($candidates as $name => $make) {
            $started = microtime(true);
            $model = $this->fit($make(), $train);
            $metrics = $this->score($model, $validation);
            $validationResults[$name] = $metrics + ['seconds' => microtime(true) - $started];
            $this->line(sprintf('  %-32s validation accuracy %5.1f%%  top-3 %5.1f%%  macro-F1 %.3f  (%.1fs)',
                $name, 100 * $metrics['accuracy'], 100 * $metrics['top3'], $metrics['macro_f1'], microtime(true) - $started));
        }

        uasort($validationResults, fn ($a, $b) => $b['macro_f1'] <=> $a['macro_f1']);
        $chosen = array_key_first($validationResults);
        $this->info("Chosen on validation macro-F1: {$chosen}");

        /*
         * The best of each FAMILY is also refitted and tested, so the report
         * can compare Naive Bayes with softmax regression on the test set, not
         * only the winner with the baseline. Only $chosen is saved.
         */
        $bestNb = $this->bestOf($validationResults, 'Naive Bayes');
        $bestSr = $this->bestOf($validationResults, 'Softmax regression');

        $testResults = [];
        $finalModels = [];
        foreach (array_unique([$chosen, $bestNb, $bestSr]) as $name) {
            $finalModels[$name] = $this->fit($candidates[$name](), $rows);
            $testResults[$name] = $this->score($finalModels[$name], $test);
        }

        $baselineRanked = array_map(fn (array $r) => PsicDataset::titleSearch($r['text'], $codes), $test);
        $testResults['Title search (before ML)'] = Metrics::evaluate(array_column($test, 'label'), $baselineRanked);

        $this->newLine();
        $this->table(
            ['On the hand-written test set', 'Accuracy', 'Top-3', 'Macro-F1'],
            array_map(fn ($name, $m) => [$name, $this->pct($m['accuracy']), $this->pct($m['top3']), sprintf('%.3f', $m['macro_f1'])],
                array_keys($testResults), $testResults),
        );

        $final = $finalModels[$chosen];
        $final = new TextModel($final->vectorizer, $final->classifier, [
            'name' => 'psic-classifier',
            'trained_at' => now()->toIso8601String(),
            'model' => $chosen,
            'seed' => $seed,
            'training_rows' => count($rows),
            'codes' => count($codes),
            'features' => $final->vectorizer->size(),
            'test' => [
                'n' => $testResults[$chosen]['n'],
                'accuracy' => round($testResults[$chosen]['accuracy'], 4),
                'top3' => round($testResults[$chosen]['top3'], 4),
                'macro_f1' => round($testResults[$chosen]['macro_f1'], 4),
            ],
        ]);
        $final->save(PsicSuggester::modelPath());
        PsicSuggester::reset();

        $report = $this->report($rows, $train, $validation, $test, $codes, $validationResults, $testResults, $chosen, $final, $seed);
        $reportPath = dirname(base_path()).'/docs/ml/psic-classifier.md';
        @mkdir(dirname($reportPath), 0775, true);
        file_put_contents($reportPath, $report);

        $this->info('Saved '.PsicSuggester::modelPath().' ('.round(filesize(PsicSuggester::modelPath()) / 1024).' KB) and '.$reportPath);

        return self::SUCCESS;
    }

    /** @param list<array{text: string, label: string}> $rows */
    private function fit(Classifier $classifier, array $rows): TextModel
    {
        $vectorizer = (new TfidfVectorizer(self::VECTORIZER))->fit(array_column($rows, 'text'));
        $vectors = array_map(fn (array $r) => $vectorizer->transform($r['text']), $rows);
        $classifier->fit($vectors, array_column($rows, 'label'), $vectorizer->size());

        return new TextModel($vectorizer, $classifier);
    }

    /** @param list<array{text: string, label: string}> $rows */
    private function score(TextModel $model, array $rows): array
    {
        $ranked = array_map(
            fn (array $r) => array_column($model->rank($r['text'], 3), 'label'),
            $rows,
        );

        return Metrics::evaluate(array_column($rows, 'label'), $ranked);
    }

    private function bestOf(array $results, string $family): string
    {
        foreach (array_keys($results) as $name) {
            if (str_starts_with($name, $family)) {
                return $name;
            }
        }

        return array_key_first($results);
    }

    /** @return list<array{text: string, label: string}> */
    private function testRows(): array
    {
        $handle = fopen(resource_path('ml/psic/test-descriptions.csv'), 'r');
        fgetcsv($handle);
        $rows = [];
        while (($line = fgetcsv($handle)) !== false) {
            if (count($line) >= 2 && trim($line[0]) !== '') {
                $rows[] = ['text' => $line[0], 'label' => trim($line[1])];
            }
        }
        fclose($handle);

        return $rows;
    }

    private function pct(float $v): string
    {
        return sprintf('%.1f%%', 100 * $v);
    }

    private function report(array $rows, array $train, array $validation, array $test, array $codes, array $validationResults, array $testResults, string $chosen, TextModel $final, int $seed): string
    {
        $chosenTest = $testResults[$chosen];
        $lines = [];
        $lines[] = '# Smart Business Classification Assistant: training report';
        $lines[] = '';
        $lines[] = 'Generated by `php artisan ml:train-psic --seed='.$seed.'` on '.now()->format('j F Y, g:i A').'. Rerunning the command with the same seed reproduces every number below.';
        $lines[] = '';
        $lines[] = '## Data';
        $lines[] = '';
        $lines[] = '| Set | Rows | Source |';
        $lines[] = '|---|---|---|';
        $lines[] = '| Training | '.count($train).' | Generated from `resources/ml/psic/phrases.php` and the official PSIC titles through sentence templates (English, Filipino, Taglish; 20% with a typo) |';
        $lines[] = '| Validation | '.count($validation).' | 20% of the generated rows, stratified by code, used only to choose the model |';
        $lines[] = '| Test | '.count($test).' | `resources/ml/psic/test-descriptions.csv`, written separately in an owner\'s own words, never used for training or model choice |';
        $lines[] = '';
        $lines[] = count($codes).' PSIC codes; '.$final->vectorizer->size().' TF-IDF features (words, word pairs and 3–4 letter character n-grams).';
        $lines[] = '';
        $lines[] = '## Model selection (validation split)';
        $lines[] = '';
        $lines[] = '| Candidate | Accuracy | Top-3 | Macro-F1 | Training time |';
        $lines[] = '|---|---|---|---|---|';
        foreach ($validationResults as $name => $m) {
            $lines[] = sprintf('| %s%s | %s | %s | %.3f | %.1f s |', $name, $name === $chosen ? ' **(chosen)**' : '', $this->pct($m['accuracy']), $this->pct($m['top3']), $m['macro_f1'], $m['seconds']);
        }
        $lines[] = '';
        $lines[] = '## Results on the hand-written test set';
        $lines[] = '';
        $lines[] = '| Method | Accuracy | Top-3 | Macro-F1 |';
        $lines[] = '|---|---|---|---|';
        foreach ($testResults as $name => $m) {
            $lines[] = sprintf('| %s | %s | %s | %.3f |', $name, $this->pct($m['accuracy']), $this->pct($m['top3']), $m['macro_f1']);
        }
        $lines[] = '';
        $lines[] = 'The assistant shows three suggestions, so **top-3 accuracy** is the figure that matches what an applicant experiences: the share of descriptions whose correct code is among the three shown.';
        $lines[] = '';
        $lines[] = '## Where the deployed model is wrong on the test set';
        $lines[] = '';
        $model = $final;
        $misses = [];
        foreach ($test as $r) {
            $top = $model->rank($r['text'], 3);
            $first = $top[0]['label'] ?? '-';
            if ($first !== $r['label']) {
                $inTop3 = in_array($r['label'], array_column($top, 'label'), true);
                $misses[] = sprintf('| %s | %s %s | %s %s | %s |', $r['text'], $r['label'], $this->short($codes[$r['label']] ?? ''), $first, $this->short($codes[$first] ?? ''), $inTop3 ? 'yes' : 'no');
            }
        }
        if ($misses === []) {
            $lines[] = 'None.';
        } else {
            $lines[] = '| Description | Correct code | Model\'s first choice | Correct code in top 3? |';
            $lines[] = '|---|---|---|---|';
            array_push($lines, ...$misses);
        }
        $lines[] = '';
        $lines[] = '## Limitations';
        $lines[] = '';
        $lines[] = '- The training rows are generated, not collected. The test set is independent of them but was written by the developers, not by applicants, so it measures generalisation to new phrasing, not field accuracy.';
        $lines[] = '- Every confirmed choice an applicant makes after seeing the suggestions is a real labelled example; retraining on those is the next step.';
        $lines[] = '- The model only knows the 133 codes in the reference list. A trade outside it is matched to its nearest code, so the applicant always confirms the pick.';
        $lines[] = '';

        return implode("\n", $lines);
    }

    private function short(string $title): string
    {
        return '('.(mb_strlen($title) > 40 ? mb_substr($title, 0, 40).'…' : $title).')';
    }
}
