<?php

use App\Support\DashboardAnalytics;
use Illuminate\Support\Facades\DB;

/*
 * Top Five Business Categories counts each active business once, under its
 * main category: the line of business filed first.
 *
 * It counted a business once per line. A business with two lines was two of
 * the "active businesses with a category on record", so the panel's total
 * disagreed with the Active Businesses card on the same screen (manuscript
 * TC053: "2 active businesses" against a card reading 1), and the panel's
 * own definition, "Each business counts under its main category only", was
 * not what the arithmetic did.
 */

/** Two PSIC codes from the seeded table, in id order. */
function categoryPsicIds(): array
{
    return DB::table('psic_codes')->orderBy('id')->limit(2)->pluck('id')->map(fn ($id) => (int) $id)->all();
}

function categoryLine(int $businessId, int $psicId): int
{
    return DB::table('business_lines')->insertGetId([
        'business_id' => $businessId,
        'psic_code_id' => $psicId,
        'created_at' => now(),
        'updated_at' => now(),
    ]);
}

it('counts an active business with two lines of business once in the categories total, as the Active Businesses card does', function () {
    $office = anaOffice();
    [$first, $second] = categoryPsicIds();

    $business = anaBusiness();
    categoryLine($business, $first);
    categoryLine($business, $second);
    anaPermit($business, $office['permit_code']);

    $report = DashboardAnalytics::build(12, $office['code']);
    $categories = $report['top_lines_of_business'];

    expect($report['kpis']['active_businesses'])->toBe(1)
        ->and($categories['total'])->toBe(1)
        ->and($categories['total'])->toBe($report['kpis']['active_businesses'])
        ->and(array_sum(array_column($categories['rows'], 'count')))->toBe(1);
});

it('counts a business once in the every-office categories total the super admin sees', function () {
    [$first, $second] = categoryPsicIds();
    $before = DashboardAnalytics::build();

    $business = anaBusiness();
    categoryLine($business, $first);
    categoryLine($business, $second);
    anaPermit($business, 'BUSINESS');

    $after = DashboardAnalytics::build();

    expect($after['kpis']['active_businesses'] - $before['kpis']['active_businesses'])->toBe(1)
        ->and($after['top_lines_of_business']['total'] - $before['top_lines_of_business']['total'])->toBe(1);
});

it('ranks a business with several lines under its main category, the line filed first, so the rows add up to the total', function () {
    $office = anaOffice();
    [$first, $second] = categoryPsicIds();

    // Filed its first line under the first code, then added the second.
    $twoLines = anaBusiness();
    categoryLine($twoLines, $first);
    categoryLine($twoLines, $second);
    anaPermit($twoLines, $office['permit_code']);

    // One line only, under the second code.
    $oneLine = anaBusiness();
    categoryLine($oneLine, $second);
    anaPermit($oneLine, $office['permit_code']);

    $categories = DashboardAnalytics::build(12, $office['code'])['top_lines_of_business'];
    $counts = collect($categories['rows'])->mapWithKeys(fn (array $row) => [$row['psic_code'] => $row['count']]);
    $codes = DB::table('psic_codes')->whereIn('id', [$first, $second])->pluck('code', 'id');

    expect($categories['total'])->toBe(2)
        ->and($categories['groups'])->toBe(2)
        ->and($counts[$codes[$first]])->toBe(1)
        ->and($counts[$codes[$second]])->toBe(1)
        ->and(array_sum(array_column($categories['rows'], 'share')))->toBe(100.0);
});
