<?php

use App\Models\Application;
use App\Models\Business;
use App\Models\PermitType;
use App\Models\User;
use App\Services\FeeCalculator;
use App\Services\WorkflowService;

/*
 * "Has a signboard or billboard" on Business Operation, and the area that
 * prices it (manuscript TC013, Appendix 4 Run 1, 14 December 2026).
 *
 * The tick promised "Adds the signage fee." and added nothing: the rule it
 * switches on, `permit.sign_billboard` (Sec. 3Z.01(1)), is ₱25.00 per sq. m.
 * or fraction thereof of `sign_billboard_sqm`, and no screen asked for that
 * area, so FeeCalculator::compute had no basis and dropped the line. The
 * wizard asks "Signboard area (sq. m.)" under the tick now.
 */

/** A draft of Nena's sari-sari store, with this fee profile, as the owner files it. */
function signboardFiling(array $profile, string $type = 'new'): Application
{
    $owner = User::where('email', 'owner@biztrack.local')->firstOrFail();
    $business = Business::where('owner_user_id', $owner->id)->firstOrFail();

    $app = Application::create([
        'business_id' => $business->id,
        'applicant_user_id' => $owner->id,
        'application_type' => $type,
        'status' => 'draft',
        'fee_profile' => $profile,
    ]);
    $app->permitTypes()->sync(PermitType::where('code', 'BUSINESS')->pluck('id')->all());

    return $app->fresh();
}

/** The restaurant TC010 files: a carinderia's line, 45 sq. m., ₱200,000. */
function signboardProfile(array $extra = []): array
{
    return [
        'lines' => [[
            'category' => 'restaurant',
            'permit_category' => 'restaurant_nonfranchised_fastfood',
            'capitalization' => 200000,
        ]],
        'capitalization' => 200000,
        'floor_area_sqm' => 45,
        'storeys' => 1,
        ...$extra,
    ];
}

function signageLine(array $assessed): ?array
{
    return collect($assessed['items'])->firstWhere('code', 'permit.sign_billboard');
}

/* ── What the signboard costs ───────────────────────────────────────────── */

it('bills a ticked signboard ₱25 for each square metre of its area (Sec. 3Z.01(1))', function () {
    $app = signboardFiling(signboardProfile([
        'flags' => ['has_signage'],
        'sign_billboard_sqm' => 2,
    ]));

    $line = signageLine(app(FeeCalculator::class)->assess($app));

    expect($line)->not->toBeNull()
        ->and($line['amount'])->toBe(50.0)
        ->and($line['section'])->toBe('Sec. 3Z.01(1)')
        ->and($line['group'])->toBe('regulatory');
});

it('counts a fraction of a square metre as a whole one, as the Code prices it "per sq.m. or fraction thereof"', function () {
    // Pairs, not keys: PHP truncates a float array key to an integer.
    $cases = [
        [0.5, 25.0],   // less than one square metre is still one
        [2.5, 75.0],   // 3 x 25, not 62.50
        [2.01, 75.0],
        [3, 75.0],     // a whole area is not rounded past itself
    ];

    foreach ($cases as [$sqm, $amount]) {
        $app = signboardFiling(signboardProfile([
            'flags' => ['has_signage'],
            'sign_billboard_sqm' => $sqm,
        ]));

        expect(signageLine(app(FeeCalculator::class)->assess($app))['amount'])
            ->toBe($amount, "{$sqm} sq. m.");
    }
});

it('bills no signage line when the signboard box is not ticked, whatever area is on file', function () {
    $app = signboardFiling(signboardProfile([
        'flags' => [],
        'sign_billboard_sqm' => 4,
    ]));

    expect(signageLine(app(FeeCalculator::class)->assess($app)))->toBeNull();
});

it('bills an older filing ticked without an area as before: no signage line, and every other line intact', function () {
    /*
     * Filed before the area was asked. Not guessed at, and not a failure:
     * there is still no basis to price the sign on, so the bill is what it
     * was. BPLO can add the fee by hand on the Tax Order.
     */
    $calculator = app(FeeCalculator::class);
    $without = $calculator->assess(signboardFiling(signboardProfile(['flags' => []])));

    foreach ([['flags' => ['has_signage']], ['flags' => ['has_signage'], 'sign_billboard_sqm' => null]] as $old) {
        $assessed = $calculator->assess(signboardFiling(signboardProfile($old)));

        expect(signageLine($assessed))->toBeNull()
            ->and($assessed['total'])->toBe($without['total']);
    }
});

it('puts the signage fee on the Tax Order of a filing whose owner gave the area', function () {
    $app = signboardFiling(signboardProfile([
        'flags' => ['has_signage'],
        'sign_billboard_sqm' => 2,
    ]));

    $order = app(WorkflowService::class)->assessFees($app);
    $line = collect($order->line_items)->firstWhere('code', 'permit.sign_billboard');

    expect($line)->not->toBeNull()
        ->and((float) $line['amount'])->toBe(50.0)
        ->and((float) $order->total_amount)->toBe(round(collect($order->line_items)->sum('amount'), 2));
});

/* ── What the API accepts ───────────────────────────────────────────────── */

it('stores the signboard area with the rest of the fee profile', function () {
    $app = signboardFiling([]);

    $this->withHeaders(authAs('owner@biztrack.local'))
        ->putJson("/api/v1/applications/{$app->id}", [
            'fee_profile' => signboardProfile([
                'flags' => ['has_signage'],
                'sign_billboard_sqm' => 2.5,
            ]),
        ])
        ->assertOk()
        ->assertJsonPath('data.fee_profile.sign_billboard_sqm', 2.5);

    expect(signageLine(app(FeeCalculator::class)->assess($app->fresh()))['amount'])->toBe(75.0);
});

it('refuses a signboard area that is not a sane number of square metres, as it refuses a business area', function () {
    $app = signboardFiling([]);
    $put = fn (mixed $sqm) => $this->withHeaders(authAs('owner@biztrack.local'))
        ->putJson("/api/v1/applications/{$app->id}", [
            'fee_profile' => ['flags' => ['has_signage'], 'sign_billboard_sqm' => $sqm],
        ]);

    foreach (['big', -1, 1_000_001] as $bad) {
        $put($bad)
            ->assertStatus(422)
            ->assertJsonValidationErrors('fee_profile.sign_billboard_sqm');
    }

    // Blank while the draft is half-typed, like every figure on the profile.
    $put(null)->assertOk();
    $put(3)->assertOk();
});
