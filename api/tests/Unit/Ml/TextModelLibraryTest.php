<?php

use App\Support\Ml\Metrics;
use App\Support\Ml\NaiveBayes;
use App\Support\Ml\SeededRandom;
use App\Support\Ml\SoftmaxRegression;
use App\Support\Ml\TextFeatures;
use App\Support\Ml\TextModel;
use App\Support\Ml\TfidfVectorizer;

/*
 * The small ML library both features are built on. Each rule here is one the
 * reported results depend on: if the split leaked a class, the vectorizer saw
 * the test set, or a saved model predicted differently from the one that was
 * evaluated, the numbers in docs/ml would describe a different model.
 */

function toyRows(): array
{
    return [
        ['text' => 'karinderya ulam at kanin', 'label' => 'food'],
        ['text' => 'lutong bahay na ulam', 'label' => 'food'],
        ['text' => 'kainan lugaw at pancit', 'label' => 'food'],
        ['text' => 'eatery home cooked meals', 'label' => 'food'],
        ['text' => 'laundry wash and fold', 'label' => 'laundry'],
        ['text' => 'labahan per kilo', 'label' => 'laundry'],
        ['text' => 'dry cleaning ng barong', 'label' => 'laundry'],
        ['text' => 'self service laundry shop', 'label' => 'laundry'],
        ['text' => 'hardware pako at semento', 'label' => 'hardware'],
        ['text' => 'construction supply store', 'label' => 'hardware'],
        ['text' => 'building materials at yero', 'label' => 'hardware'],
        ['text' => 'hardware store lumber', 'label' => 'hardware'],
    ];
}

function toyModel(string $kind): TextModel
{
    $rows = toyRows();
    $vectorizer = (new TfidfVectorizer(['min_df' => 1]))->fit(array_column($rows, 'text'));
    $classifier = $kind === 'nb' ? new NaiveBayes(0.1) : new SoftmaxRegression(30, 0.5, 1.0e-5, 3);
    $classifier->fit(array_map(fn ($r) => $vectorizer->transform($r['text']), $rows), array_column($rows, 'label'), $vectorizer->size());

    return new TextModel($vectorizer, $classifier);
}

it('folds accents and case so spellings of one word meet', function () {
    expect(TextFeatures::normalize('Ñ KARINDERYA, Café!'))->toBe('n karinderya cafe');
});

it('keeps trade words and drops only English and Filipino filler', function () {
    expect(TextFeatures::words('nagtitinda po ng bigas sa palengke'))->toBe(['nagtitinda', 'bigas', 'palengke']);
});

it('gives misspellings shared character n-grams so an unseen spelling still lands near the known one', function () {
    $a = array_keys(TextFeatures::counts('karinderya'));
    $b = array_keys(TextFeatures::counts('karenderya'));

    expect(count(array_intersect($a, $b)))->toBeGreaterThan(5);
});

it('learns the toy trades with both classifiers and ranks the right one first', function (string $kind) {
    $model = toyModel($kind);

    expect($model->rank('ulam at kanin sa kanto', 1)[0]['label'])->toBe('food')
        ->and($model->rank('wash dry fold per kilo', 1)[0]['label'])->toBe('laundry')
        ->and($model->rank('semento at pako', 1)[0]['label'])->toBe('hardware');
})->with(['nb', 'softmax']);

it('returns probabilities that sum to one, highest first', function (string $kind) {
    $ranked = toyModel($kind)->rank('labahan', 3);
    $p = array_column($ranked, 'probability');

    expect(array_sum($p))->toEqualWithDelta(1.0, 1.0e-9)
        ->and($p)->toBe(array_values(collect($p)->sortDesc()->all()));
})->with(['nb', 'softmax']);

it('answers nothing for text that shares no feature with training, rather than guessing', function () {
    expect(toyModel('nb')->rank('zzzz qqqq', 3))->toBe([]);
});

it('predicts the same after saving and loading, so the shipped model is the evaluated one', function (string $kind) {
    $model = toyModel($kind);
    $path = tempnam(sys_get_temp_dir(), 'mltest').'.json.gz';
    $model->save($path);
    $loaded = TextModel::load($path);
    @unlink($path);

    foreach (['ulam at kanin', 'labahan per kilo', 'construction supply'] as $text) {
        $before = $model->rank($text, 3);
        $after = $loaded->rank($text, 3);
        expect(array_column($after, 'label'))->toBe(array_column($before, 'label'));
        foreach ($before as $i => $row) {
            expect($after[$i]['probability'])->toEqualWithDelta($row['probability'], 1.0e-3);
        }
    }
})->with(['nb', 'softmax']);

it('scores accuracy, top-3 and macro-F1 the way the report states them', function () {
    $actual = ['a', 'a', 'b', 'c'];
    $ranked = [['a', 'b'], ['b', 'a'], ['b'], ['a', 'b', 'c']];
    $m = Metrics::evaluate($actual, $ranked);

    expect($m['accuracy'])->toBe(0.5)              // rows 1 and 3
        ->and($m['top3'])->toBe(1.0)               // every truth is in its top three
        ->and($m['per_class']['b']['precision'])->toBe(0.5)
        ->and($m['per_class']['c']['recall'])->toBe(0.0);
});

it('keeps every class on both sides of a stratified split, the same way for the same seed', function () {
    $rows = [];
    foreach (['x', 'y', 'z'] as $label) {
        for ($i = 0; $i < 10; $i++) {
            $rows[] = ['label' => $label, 'i' => $i];
        }
    }

    [$train, $test] = Metrics::stratifiedSplit($rows, fn ($r) => $r['label'], 0.2, 5);
    [$train2, $test2] = Metrics::stratifiedSplit($rows, fn ($r) => $r['label'], 0.2, 5);

    expect(array_unique(array_column($test, 'label')))->toHaveCount(3)
        ->and(array_unique(array_column($train, 'label')))->toHaveCount(3)
        ->and(count($test))->toBe(6)
        ->and($test2)->toBe($test)
        ->and($train2)->toBe($train);
});

it('draws the same sequence from the same seed and a different one from another', function () {
    $a = new SeededRandom(42);
    $b = new SeededRandom(42);
    $c = new SeededRandom(43);
    $seqA = array_map(fn () => $a->next(), range(1, 5));

    expect(array_map(fn () => $b->next(), range(1, 5)))->toBe($seqA)
        ->and(array_map(fn () => $c->next(), range(1, 5)))->not->toBe($seqA)
        ->and(min($seqA))->toBeGreaterThanOrEqual(0.0)
        ->and(max($seqA))->toBeLessThan(1.0);
});
