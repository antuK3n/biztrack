<?php

use App\Models\PsicCode;
use App\Support\Ml\Psic\PsicSuggester;

/*
 * The Smart Business Classification Assistant, through its endpoint, with the
 * model file committed in resources/ml — the one the training report describes.
 */

beforeEach(fn () => PsicSuggester::reset());

it('suggests the carinderia code for an applicant who writes "karinderya"', function () {
    authAs('owner@biztrack.local');

    $data = $this->getJson('/api/v1/psic-suggestions?q='.urlencode('karinderya, ulam at kanin'))
        ->assertOk()
        ->json('data');

    expect($data[0]['code'])->toBe('56101')
        ->and($data[0])->toHaveKeys(['id', 'code', 'title', 'category', 'confidence'])
        ->and(count($data))->toBeLessThanOrEqual(3);
});

it('understands Taglish and everyday names the official titles never use', function (string $description, string $code) {
    authAs('owner@biztrack.local');

    $codes = array_column($this->getJson('/api/v1/psic-suggestions?q='.urlencode($description))->assertOk()->json('data'), 'code');

    expect($codes)->toContain($code);
})->with([
    'sari-sari' => ['tindahan sa harap ng bahay', '47111'],
    'bigasan' => ['bigasan sa palengke', '47211'],
    'ukay-ukay' => ['ukay ukay ng damit', '47741'],
    'water station' => ['refilling ng tubig', '36000'],
    'vulcanizing' => ['vulcanizing at change oil', '45201'],
]);

it('offers only codes the register still lists, as rows the picker can choose', function () {
    authAs('owner@biztrack.local');

    $data = $this->getJson('/api/v1/psic-suggestions?q=laundry')->assertOk()->json('data');

    foreach ($data as $row) {
        expect(PsicCode::find($row['id'])?->code)->toBe($row['code']);
    }
});

it('needs a few letters before it suggests anything', function () {
    authAs('owner@biztrack.local');

    $this->getJson('/api/v1/psic-suggestions?q=ka')->assertUnprocessable();
});

it('is not open to the public', function () {
    $this->getJson('/api/v1/psic-suggestions?q=karinderya')->assertUnauthorized();
});

it('answers nothing when the feature is switched off', function () {
    config(['ml.psic_suggestions' => false]);
    authAs('owner@biztrack.local');

    expect($this->getJson('/api/v1/psic-suggestions?q=karinderya')->assertOk()->json('data'))->toBe([]);
});

it('tells the session whether to invite a description, so the picker never promises what is switched off', function () {
    $headers = authAs('owner@biztrack.local');

    $this->withHeaders($headers)->getJson('/api/v1/auth/me')
        ->assertOk()->assertJsonPath('data.psic_suggestions', true);

    config(['ml.psic_suggestions' => false]);

    $this->withHeaders($headers)->getJson('/api/v1/auth/me')
        ->assertOk()->assertJsonPath('data.psic_suggestions', false);
});

it('knows every trade in the reference data, so none is never suggested', function () {
    $trained = array_keys(require resource_path('ml/psic/codes.php'));
    $listed = PsicCode::where('code', '!=', '00000')->pluck('code')->all();

    expect(array_values(array_diff($listed, $trained)))->toBe([]);
});
