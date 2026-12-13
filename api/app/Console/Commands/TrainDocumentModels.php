<?php

namespace App\Console\Commands;

use App\Support\Glm;
use App\Support\Ml\Classifier;
use App\Support\Ml\Documents\DocumentChecker;
use App\Support\Ml\Documents\DocumentRenderer;
use App\Support\Ml\Documents\DocumentSamples;
use App\Support\Ml\Documents\ExpectedDocumentKinds;
use App\Support\Ml\Documents\ImageQuality;
use App\Support\Ml\Documents\ReadabilityModel;
use App\Support\Ml\Documents\TesseractOcr;
use App\Support\Ml\Metrics;
use App\Support\Ml\NaiveBayes;
use App\Support\Ml\SeededRandom;
use App\Support\Ml\SoftmaxRegression;
use App\Support\Ml\TextFeatures;
use App\Support\Ml\TextModel;
use App\Support\Ml\TfidfVectorizer;
use Illuminate\Console\Command;

/**
 * Trains, evaluates and saves the two models behind Automated Document
 * Verification.
 *
 *   php artisan ml:train-documents
 *
 * Part 1, the document-kind classifier: generated document text (with
 * OCR-style errors) for ten kinds, a stratified 80/20 split, Naive Bayes and
 * softmax regression compared on validation macro-F1, the winner refitted on
 * everything.
 *
 * Part 2, readability: generated pages are rendered, damaged at random
 * severities and read back with Tesseract. The label is whether at least half
 * of the page's words survived. Two logistic regressions are fitted on 70% of
 * the pages — with and without the OCR features — and judged on the other 30%.
 *
 * Part 3, the whole check end to end on the held-out pages: is the kind read
 * correctly off a damaged photo, and how often is a file in the wrong slot
 * caught, against how often a right file is wrongly flagged.
 *
 * Needs Tesseract for parts 2 and 3. Takes a few minutes: OCR is the slow part.
 */
class TrainDocumentModels extends Command
{
    protected $signature = 'ml:train-documents
        {--per-class=300 : Generated text samples per document kind}
        {--pages=300 : Pages rendered and read back with Tesseract}
        {--seed=11 : Seed for generation, rendering, splits and training}';

    protected $description = 'Train and evaluate the document-kind classifier and the readability model, then save them.';

    private const VECTORIZER = ['bigrams' => true, 'char_min' => 3, 'char_max' => 4, 'min_df' => 3, 'max_features' => 20000];

    public function handle(): int
    {
        $seed = (int) $this->option('seed');
        if (TesseractOcr::binary() === null) {
            $this->error('Tesseract is not installed; the readability model is trained on what it reads.');

            return self::FAILURE;
        }

        // ── Part 1: kind classifier ─────────────────────────────────────
        $rows = DocumentSamples::generate((int) $this->option('per-class'), $seed);
        [$train, $validation] = Metrics::stratifiedSplit($rows, fn (array $r) => $r['label'], 0.2, $seed);
        $this->info(sprintf('Kind classifier: %d generated samples (%d train, %d validation), %d kinds.', count($rows), count($train), count($validation), count(DocumentSamples::LABELS)));

        $candidates = [
            'Naive Bayes (alpha 0.05)' => fn () => new NaiveBayes(0.05),
            'Naive Bayes (alpha 0.1)' => fn () => new NaiveBayes(0.1),
            'Naive Bayes (alpha 0.3)' => fn () => new NaiveBayes(0.3),
            'Softmax regression (10 epochs)' => fn () => new SoftmaxRegression(10, 0.5, 1.0e-5, $seed),
        ];
        $kindValidation = [];
        foreach ($candidates as $name => $make) {
            $started = microtime(true);
            $model = $this->fit($make(), $train);
            $kindValidation[$name] = $this->score($model, $validation) + ['seconds' => microtime(true) - $started];
            $this->line(sprintf('  %-32s validation accuracy %5.1f%%  macro-F1 %.3f', $name, 100 * $kindValidation[$name]['accuracy'], $kindValidation[$name]['macro_f1']));
        }
        uasort($kindValidation, fn ($a, $b) => $b['macro_f1'] <=> $a['macro_f1']);
        $chosen = array_key_first($kindValidation);
        $kindModel = $this->fit($candidates[$chosen](), $rows);
        $this->info("Chosen: {$chosen}");

        // ── Part 2: rendered, damaged, OCR'd pages ──────────────────────
        $pages = $this->renderPages((int) $this->option('pages'), $seed);
        [$pageTrain, $pageTest] = Metrics::stratifiedSplit($pages, fn (array $p) => (string) $p['readable'], 0.3, $seed);
        $this->info(sprintf('Readability: %d pages (%d readable), %d to fit and %d held out.', count($pages), array_sum(array_column($pages, 'readable')), count($pageTrain), count($pageTest)));

        $fits = [];
        $readabilityResults = [];
        foreach (['with_ocr' => ReadabilityModel::OCR_FEATURES, 'image_only' => ReadabilityModel::IMAGE_FEATURES] as $fitName => $features) {
            $key = $fitName === 'with_ocr' ? 'features_ocr' : 'features_image';
            $fit = ReadabilityModel::fit(array_column($pageTrain, $key), array_column($pageTrain, 'readable'), $features);
            if ($fit === null) {
                $this->error("The {$fitName} readability fit did not converge.");

                return self::FAILURE;
            }
            $model = new ReadabilityModel([$fitName => $fit]);
            $p = array_map(fn (array $page) => $model->probability($page[$key], $fitName), $pageTest);
            $readabilityResults[$fitName] = $this->binary(array_column($pageTest, 'readable'), $p) + ['fit' => $fit];
            $this->line(sprintf('  %-12s held-out accuracy %5.1f%%  AUC %.3f  Brier %.3f',
                $fitName, 100 * $readabilityResults[$fitName]['accuracy'], $readabilityResults[$fitName]['auc'], $readabilityResults[$fitName]['brier']));

            // Deployed fit: refitted on every page once the held-out score is recorded.
            $fits[$fitName] = ReadabilityModel::fit(array_column($pages, $key), array_column($pages, 'readable'), $features) ?? $fit;
        }
        $readability = new ReadabilityModel($fits);

        // ── Part 3: end to end on the held-out pages ────────────────────
        $endToEnd = $this->endToEnd($kindModel, $readability, $pageTest, $seed);
        $this->line(sprintf('  End to end: kind read correctly on %5.1f%% of readable held-out pages; wrong-slot files caught %5.1f%%, right files wrongly flagged %5.1f%%.',
            100 * $endToEnd['kind']['accuracy'], 100 * $endToEnd['caught'], 100 * $endToEnd['false_alarm']));

        // ── Save ────────────────────────────────────────────────────────
        $kindModel = new TextModel($kindModel->vectorizer, $kindModel->classifier, [
            'name' => 'document-kind-classifier',
            'trained_at' => now()->toIso8601String(),
            'model' => $chosen,
            'seed' => $seed,
            'training_rows' => count($rows),
        ]);
        $kindModel->save(DocumentChecker::kindModelPath());
        $readability->save(ReadabilityModel::path(), ['trained_at' => now()->toIso8601String(), 'pages' => count($pages), 'seed' => $seed]);
        DocumentChecker::reset();

        $reportPath = dirname(base_path()).'/docs/ml/document-verification.md';
        @mkdir(dirname($reportPath), 0775, true);
        file_put_contents($reportPath, $this->report($rows, $train, $validation, $kindValidation, $chosen, $pages, $pageTrain, $pageTest, $readabilityResults, $endToEnd, $seed));
        $this->info('Saved the models to resources/ml and the report to '.$reportPath);

        return self::SUCCESS;
    }

    /** @return list<array<string, mixed>> */
    private function renderPages(int $count, int $seed): array
    {
        $random = new SeededRandom($seed + 1);
        $ocr = new TesseractOcr;
        $labels = array_keys(DocumentSamples::LABELS);
        $dir = storage_path('app/ml-training');
        @mkdir($dir, 0775, true);
        $pages = [];
        $bar = $this->output->createProgressBar($count);

        for ($i = 0; $i < $count; $i++) {
            $label = $labels[$i % count($labels)];
            $text = DocumentSamples::sample($label, $random);
            $severity = $random->next() < 0.3 ? 0.0 : 0.05 + 0.95 * $random->next();

            $image = DocumentRenderer::degrade(DocumentRenderer::render($text, $label === 'valid_id', $random), $severity, $random);
            $path = "{$dir}/page-{$i}.jpg";
            imagejpeg($image, $path, $random->int(45, 90));
            imagedestroy($image);

            $quality = ImageQuality::measure($path);
            $read = $ocr->read($path) ?? ['text' => '', 'words' => 0, 'confidence' => 0.0];
            @unlink($path);

            $truth = array_unique(array_filter(TextFeatures::words($text), fn ($w) => strlen($w) >= 4));
            $found = array_flip(TextFeatures::words($read['text']));
            $recovered = $truth === [] ? 0.0 : count(array_filter($truth, fn ($w) => isset($found[$w]))) / count($truth);

            $pages[] = [
                'label' => $label,
                'severity' => $severity,
                'recovery' => $recovered,
                // The label the readability model learns: at least half the
                // page's words came back from OCR.
                'readable' => $recovered >= 0.5 ? 1 : 0,
                'features_ocr' => ReadabilityModel::features($quality, $read),
                'features_image' => ReadabilityModel::features($quality, null),
                'text' => $read['text'],
                'words' => $read['words'],
            ];
            $bar->advance();
        }
        $bar->finish();
        $this->newLine();

        return $pages;
    }

    private function endToEnd(TextModel $kindModel, ReadabilityModel $readability, array $pageTest, int $seed): array
    {
        $random = new SeededRandom($seed + 2);
        $actual = [];
        $ranked = [];
        $caught = 0;
        $wrongSlots = 0;
        $falseAlarms = 0;
        $rightSlots = 0;

        // The slots each kind can be uploaded into, for the wrong-slot test.
        $slotsFor = [];
        foreach (['DTI_SEC_CDA', 'LAND_TITLE', 'LEASE_CONTRACT', 'LESSOR_PERMIT', 'VALID_ID', 'BRGY_CLEARANCE', 'FSIC_REQ_BPLO_ASSESSMENT_NEW', 'ZONING_REQ_DECLARATION'] as $slot) {
            foreach (ExpectedDocumentKinds::for($slot) as $kind) {
                $slotsFor[$kind][] = $slot;
            }
        }
        $allSlots = array_merge(...array_values($slotsFor));

        foreach ($pageTest as $page) {
            $readable = $readability->probability($page['features_ocr'], 'with_ocr') >= DocumentChecker::READABLE_THRESHOLD;
            if (! $readable || $page['words'] < 8 || $page['label'] === 'sketch_or_photo' || $page['label'] === 'other') {
                continue;
            }
            $top = $kindModel->rank($page['text'], 3);
            $actual[] = $page['label'];
            $ranked[] = array_column($top, 'label');
            $predicted = $top[0] ?? ['label' => 'other', 'probability' => 0.0];

            // The right slot: is a correct file wrongly flagged?
            if (isset($slotsFor[$page['label']])) {
                $rightSlots++;
                if ($predicted['label'] !== $page['label'] && $predicted['probability'] >= DocumentChecker::MISMATCH_CONFIDENCE) {
                    $falseAlarms++;
                }
            }

            // A wrong slot, picked at random among the others: is it caught?
            $others = array_values(array_filter($allSlots, fn ($s) => ! in_array($page['label'], ExpectedDocumentKinds::for($s), true)));
            $slot = $random->pick($others);
            $wrongSlots++;
            if (! in_array($predicted['label'], ExpectedDocumentKinds::for($slot), true) && $predicted['probability'] >= DocumentChecker::MISMATCH_CONFIDENCE) {
                $caught++;
            }
        }

        return [
            'kind' => Metrics::evaluate($actual, $ranked),
            'caught' => $wrongSlots > 0 ? $caught / $wrongSlots : 0.0,
            'false_alarm' => $rightSlots > 0 ? $falseAlarms / $rightSlots : 0.0,
            'wrong_slots' => $wrongSlots,
            'right_slots' => $rightSlots,
        ];
    }

    private function fit(Classifier $classifier, array $rows): TextModel
    {
        $vectorizer = (new TfidfVectorizer(self::VECTORIZER))->fit(array_column($rows, 'text'));
        $classifier->fit(array_map(fn ($r) => $vectorizer->transform($r['text']), $rows), array_column($rows, 'label'), $vectorizer->size());

        return new TextModel($vectorizer, $classifier);
    }

    private function score(TextModel $model, array $rows): array
    {
        return Metrics::evaluate(
            array_column($rows, 'label'),
            array_map(fn ($r) => array_column($model->rank($r['text'], 3), 'label'), $rows),
        );
    }

    /** @param list<int> $y @param list<float> $p */
    private function binary(array $y, array $p): array
    {
        $tp = $tn = $fp = $fn = 0;
        foreach ($y as $i => $truth) {
            $predicted = $p[$i] >= DocumentChecker::READABLE_THRESHOLD ? 1 : 0;
            match (true) {
                $predicted === 1 && $truth === 1 => $tp++,
                $predicted === 0 && $truth === 0 => $tn++,
                $predicted === 1 && $truth === 0 => $fp++,
                default => $fn++,
            };
        }
        $n = max(1, count($y));

        return [
            'accuracy' => ($tp + $tn) / $n,
            'auc' => Glm::auc($y, $p) ?? 0.0,
            'brier' => Glm::brier($y, $p) ?? 0.0,
            // Of the unreadable files, the share flagged — what the feature is for.
            'unreadable_caught' => ($tn + $fp) > 0 ? $tn / ($tn + $fp) : 0.0,
            // Of the readable files, the share wrongly flagged — what it costs.
            'readable_flagged' => ($tp + $fn) > 0 ? $fn / ($tp + $fn) : 0.0,
            'confusion' => compact('tp', 'tn', 'fp', 'fn'),
        ];
    }

    private function report(array $rows, array $train, array $validation, array $kindValidation, string $chosen, array $pages, array $pageTrain, array $pageTest, array $readabilityResults, array $endToEnd, int $seed): string
    {
        $pct = fn (float $v) => sprintf('%.1f%%', 100 * $v);
        $l = [];
        $l[] = '# Automated Document Verification: training report';
        $l[] = '';
        $l[] = 'Generated by `php artisan ml:train-documents --seed='.$seed.'` on '.now()->format('j F Y, g:i A').'. Rerunning the command with the same seed and the same Tesseract version reproduces these numbers.';
        $l[] = '';
        $l[] = '## 1. Document-kind classifier';
        $l[] = '';
        $l[] = count($rows).' generated document texts across '.count(DocumentSamples::LABELS).' kinds ('.count($train).' train, '.count($validation).' validation, stratified). Each is the standing wording of the document with invented names, numbers and places, some lines removed, and OCR-style character errors added.';
        $l[] = '';
        $l[] = '| Candidate | Validation accuracy | Macro-F1 |';
        $l[] = '|---|---|---|';
        foreach ($kindValidation as $name => $m) {
            $l[] = sprintf('| %s%s | %s | %.3f |', $name, $name === $chosen ? ' **(chosen)**' : '', $pct($m['accuracy']), $m['macro_f1']);
        }
        $l[] = '';
        $l[] = '## 2. Readability model';
        $l[] = '';
        $l[] = count($pages).' pages were rendered from generated text, damaged at random severities (blur, lost resolution, darkness or wash-out, low contrast, noise, tilt), saved as JPEG and read back with Tesseract. A page is labelled **readable** when at least half of its words came back. '.array_sum(array_column($pages, 'readable')).' of '.count($pages).' were readable. Fitted on '.count($pageTrain).' pages, judged on the other '.count($pageTest).'.';
        $l[] = '';
        $l[] = '| Fit | Held-out accuracy | AUC | Brier score | Unreadable files caught | Readable files wrongly flagged |';
        $l[] = '|---|---|---|---|---|---|';
        foreach ($readabilityResults as $name => $m) {
            $l[] = sprintf('| %s | %s | %.3f | %.3f | %s | %s |', $name === 'with_ocr' ? 'With OCR features' : 'Image only', $pct($m['accuracy']), $m['auc'], $m['brier'], $pct($m['unreadable_caught']), $pct($m['readable_flagged']));
        }
        $l[] = '';
        foreach ($readabilityResults as $name => $m) {
            $l[] = '**Coefficients, '.($name === 'with_ocr' ? 'with OCR features' : 'image only').'** (standardised features, so sizes are comparable):';
            $l[] = '';
            $l[] = '| Term | Coefficient | Std. error | p-value |';
            $l[] = '|---|---|---|---|';
            $terms = ['intercept', ...$m['fit']['features']];
            foreach ($terms as $j => $term) {
                $l[] = sprintf('| %s | %.3f | %.3f | %s |', $term, $m['fit']['coefficients'][$j], $m['fit']['standard_errors'][$j], $m['fit']['p_values'][$j] < 0.001 ? '< 0.001' : sprintf('%.3f', $m['fit']['p_values'][$j]));
            }
            $l[] = '';
        }
        $l[] = '## 3. The whole check, end to end';
        $l[] = '';
        $l[] = 'On the held-out pages the model calls readable (document kinds only):';
        $l[] = '';
        $l[] = '| Measure | Result |';
        $l[] = '|---|---|';
        $l[] = '| Kind read correctly from the OCR text | '.$pct($endToEnd['kind']['accuracy']).' (macro-F1 '.sprintf('%.3f', $endToEnd['kind']['macro_f1']).', n = '.$endToEnd['kind']['n'].') |';
        $l[] = '| Files put in the wrong slot that were caught | '.$pct($endToEnd['caught']).' (n = '.$endToEnd['wrong_slots'].') |';
        $l[] = '| Files in the right slot that were wrongly flagged | '.$pct($endToEnd['false_alarm']).' (n = '.$endToEnd['right_slots'].') |';
        $l[] = '';
        $l[] = '## Limitations';
        $l[] = '';
        $l[] = '- Every page here is generated. Real phone photos have shadows, folds, hands, backgrounds and layouts the renderer does not draw, so the field accuracy will be lower than these figures. The verdicts stored on real uploads, and whether the applicant replaced or kept each flagged file, are the data to measure and retrain on.';
        $l[] = '- The readability label is "Tesseract recovered at least half the words". An officer can sometimes read a file Tesseract cannot, which is why a flagged file can always be kept.';
        $l[] = '- A file in a document slot where Tesseract finds at most '.(DocumentChecker::NO_TEXT_MAX_WORDS === 1 ? 'one word' : DocumentChecker::NO_TEXT_MAX_WORDS.' words').' is told no text was found, not that it is blurry: the readability label counts recovered words, so a sharp picture with no text in it would otherwise score as unreadable. Sketch and photo slots keep the image-only check.';
        $l[] = '- The check warns and never blocks. The officer reviewing the filing decides.';
        $l[] = '';

        return implode("\n", $l);
    }
}
