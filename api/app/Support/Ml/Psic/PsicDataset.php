<?php

namespace App\Support\Ml\Psic;

use App\Support\Ml\SeededRandom;

/**
 * Builds the training rows for the Smart Business Classification Assistant.
 *
 * ── Where the data comes from, and what that means for the results ─────────
 *
 * BizTrack has too few real descriptions to learn 133 trades from: the live
 * register held 34 typed product descriptions when this was written. So the
 * training rows are GENERATED: each code's phrases (resources/ml/psic/
 * phrases.php) and official title are placed into sentence templates an owner
 * might type, in English, Filipino and Taglish, with a share of typos added
 * the way people actually misspell on a phone.
 *
 * That is weak supervision, and the report says so. The model is never judged
 * on generated rows alone: its headline figures come from test-descriptions.csv,
 * written separately in an owner's own words, and from a baseline that does
 * what the picker did before — match the words of the description against the
 * official titles. The honest claim is "better than title search on
 * descriptions written independently", not "N% accurate in the field".
 */
final class PsicDataset
{
    /**
     * Sentence frames. {p} is one phrase; {p1} and {p2} are two different
     * phrases of the same code, because owners often name two things they sell.
     */
    private const TEMPLATES = [
        '{p}', '{p}', '{p} business', '{p} shop', 'small {p}', 'my {p}', '{p} services',
        'we have a {p}', 'nagtitinda ng {p}', 'nagbebenta ng {p}', 'may {p} ako',
        '{p} sa bahay', 'maliit na {p}', 'negosyo ko ay {p}', '{p} ang negosyo ko',
        'plano kong magbukas ng {p}', '{p} malapit sa palengke', '{p} sa barangay',
        'mag-oopen ng {p}', '{p1} at {p2}', '{p1}, {p2}', '{p1} and {p2}',
    ];

    /** Words that start most official titles and say nothing about the trade itself. */
    private const TITLE_PREFIXES = [
        'retail sale of ', 'retail sale in ', 'wholesale of ', 'manufacture of ', 'other ',
        'activities of ', 'operation of ', 'renting and leasing of ', 'repair of ',
    ];

    /**
     * @param  array<string, string>  $codes  code => official title
     * @param  array<string, list<string>>  $phrases  code => everyday names
     * @return list<array{text: string, label: string}>
     */
    public static function generate(array $codes, array $phrases, int $perCode = 40, int $seed = 7): array
    {
        $random = new SeededRandom($seed);
        $rows = [];

        foreach ($codes as $code => $title) {
            $pool = [...($phrases[$code] ?? []), ...self::titlePhrases($title)];
            $pool = array_values(array_unique(array_map('mb_strtolower', $pool)));

            $seen = [];
            $attempts = 0;
            while (count($seen) < $perCode && $attempts < $perCode * 6) {
                $attempts++;
                $template = $random->pick(self::TEMPLATES);

                if (str_contains($template, '{p1}')) {
                    if (count($pool) < 2) {
                        continue;
                    }
                    $a = $random->pick($pool);
                    do {
                        $b = $random->pick($pool);
                    } while ($b === $a);
                    $text = str_replace(['{p1}', '{p2}'], [$a, $b], $template);
                } else {
                    $text = str_replace('{p}', $random->pick($pool), $template);
                }

                if ($random->next() < 0.2) {
                    $text = self::typo($text, $random);
                }

                if (! isset($seen[$text])) {
                    $seen[$text] = true;
                    $rows[] = ['text' => $text, 'label' => (string) $code];
                }
            }
        }

        return $rows;
    }

    /**
     * The official title, the part in brackets on its own ("sari-sari store"),
     * and the title without its stock opening ("rice, corn and other grains").
     *
     * @return list<string>
     */
    private static function titlePhrases(string $title): array
    {
        $out = [$title];

        if (preg_match('/\(([^)]+)\)/', $title, $m)) {
            $out[] = $m[1];
        }

        $bare = strtolower(trim((string) preg_replace('/\([^)]*\)/', '', $title)));
        foreach (self::TITLE_PREFIXES as $prefix) {
            if (str_starts_with($bare, $prefix)) {
                $out[] = substr($bare, strlen($prefix));
                break;
            }
        }

        return $out;
    }

    /** One realistic slip in one longer word: a letter dropped, doubled or swapped. */
    private static function typo(string $text, SeededRandom $random): string
    {
        $words = explode(' ', $text);
        $long = array_keys(array_filter($words, fn (string $w) => strlen($w) > 4));
        if ($long === []) {
            return $text;
        }

        $i = $random->pick($long);
        $w = $words[$i];
        $at = $random->int(1, strlen($w) - 2);

        $words[$i] = match ($random->int(0, 2)) {
            0 => substr($w, 0, $at).substr($w, $at + 1),
            1 => substr($w, 0, $at).$w[$at].substr($w, $at),
            default => substr($w, 0, $at - 1).$w[$at].$w[$at - 1].substr($w, $at + 1),
        };

        return implode(' ', $words);
    }

    /**
     * The before-ML way of finding a trade, as the comparison baseline: rank
     * the titles by how many of the description's words they contain.
     *
     * The picker itself does an exact substring test on the whole query, which
     * finds nothing at all for a sentence; scoring word overlap is the fairest
     * version of "search the titles" there is, so the model is compared against
     * a baseline that has been given every chance.
     *
     * @param  array<string, string>  $codes
     * @return list<string> codes, best first
     */
    public static function titleSearch(string $description, array $codes): array
    {
        $words = array_filter(
            explode(' ', strtolower((string) preg_replace('/[^a-z0-9 ]+/i', ' ', $description))),
            fn (string $w) => strlen($w) > 2,
        );

        $scores = [];
        foreach ($codes as $code => $title) {
            $haystack = strtolower($title);
            $score = 0;
            foreach ($words as $word) {
                if (str_contains($haystack, $word)) {
                    $score++;
                }
            }
            if ($score > 0) {
                $scores[(string) $code] = $score;
            }
        }
        arsort($scores);

        return array_map('strval', array_keys($scores));
    }
}
