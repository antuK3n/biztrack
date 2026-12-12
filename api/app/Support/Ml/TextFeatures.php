<?php

namespace App\Support\Ml;

/**
 * Turns free text into the countable features both text models learn from.
 *
 * ── Why character n-grams and not words alone ──────────────────────────────
 *
 * Applicants write the way they talk: "karinderya", "carinderia",
 * "karenderya", "kainan", "lutong bahay". A model that only knows whole words
 * treats every one of those spellings as a stranger. Character 3- and 4-grams
 * ("kar", "ari", "rind", "inde") overlap across the spellings, so a variant the
 * training set never contained still lands near the ones it did. The same
 * property absorbs the noise Tesseract puts into a scanned document ("CERTIFlCATE",
 * "Busmess"), which is why the document classifier uses the same features.
 *
 * Word unigrams and bigrams stay beside them because a whole word is a far
 * stronger signal when it IS spelled the usual way ("sari sari", "contract of
 * lease"), and the bigram keeps two-word names together.
 *
 * ── Why the stop list is short and bilingual ───────────────────────────────
 *
 * Only words that carry no trade at all are dropped: English and Filipino
 * function words ("the", "ng", "sa", "po"). Verbs such as "nagtitinda" are
 * kept on purpose — "nagtitinda ng" leans toward retail, "nag-aayos ng"
 * toward repair, and that lean is information.
 */
final class TextFeatures
{
    private const STOP_WORDS = [
        // English
        'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'i', 'in', 'is', 'it',
        'its', 'my', 'of', 'on', 'or', 'our', 'the', 'to', 'we', 'with',
        // Filipino and Taglish particles
        'ang', 'ako', 'at', 'ay', 'din', 'ito', 'iyan', 'ko', 'kami', 'lang', 'mga', 'na',
        'namin', 'nang', 'natin', 'ng', 'ni', 'pa', 'po', 'rin', 'sa', 'si', 'yan', 'yung',
    ];

    /** Accented letters folded to their plain form, so "ñ" and "n" are one letter. */
    private const FOLD = [
        'á' => 'a', 'à' => 'a', 'â' => 'a', 'ä' => 'a', 'ã' => 'a',
        'é' => 'e', 'è' => 'e', 'ê' => 'e', 'ë' => 'e',
        'í' => 'i', 'ì' => 'i', 'î' => 'i', 'ï' => 'i',
        'ó' => 'o', 'ò' => 'o', 'ô' => 'o', 'ö' => 'o', 'õ' => 'o',
        'ú' => 'u', 'ù' => 'u', 'û' => 'u', 'ü' => 'u',
        'ñ' => 'n', 'ç' => 'c',
    ];

    /** Lower case, accents folded, anything that is not a letter or digit made a space. */
    public static function normalize(string $text): string
    {
        $text = strtr(mb_strtolower($text), self::FOLD);
        $text = (string) preg_replace('/[^a-z0-9]+/', ' ', $text);

        return trim((string) preg_replace('/\s+/', ' ', $text));
    }

    /** @return list<string> the words that carry meaning, in order */
    public static function words(string $text): array
    {
        $normalized = self::normalize($text);
        if ($normalized === '') {
            return [];
        }

        static $stop = null;
        $stop ??= array_flip(self::STOP_WORDS);

        return array_values(array_filter(
            explode(' ', $normalized),
            fn (string $w) => strlen($w) > 1 && ! isset($stop[$w]),
        ));
    }

    /**
     * Feature counts for one text.
     *
     * Prefixes keep the three kinds apart, so the word "bar" and the character
     * trigram "bar" inside "barbershop" are not mistaken for each other.
     *
     * @param  array{bigrams?: bool, char_min?: int, char_max?: int}  $options
     * @return array<string, int>
     */
    public static function counts(string $text, array $options = []): array
    {
        $bigrams = $options['bigrams'] ?? true;
        $charMin = $options['char_min'] ?? 3;
        $charMax = $options['char_max'] ?? 4;

        $words = self::words($text);
        $counts = [];

        foreach ($words as $i => $word) {
            $counts['w:'.$word] = ($counts['w:'.$word] ?? 0) + 1;

            if ($bigrams && $i > 0) {
                $key = 'b:'.$words[$i - 1].'_'.$word;
                $counts[$key] = ($counts[$key] ?? 0) + 1;
            }

            // Padded with word boundaries, so a gram at the start of a word
            // ("<kar") is told apart from the same letters in the middle.
            if ($charMax > 0) {
                $padded = '<'.$word.'>';
                $length = strlen($padded);
                for ($n = $charMin; $n <= $charMax; $n++) {
                    for ($start = 0; $start + $n <= $length; $start++) {
                        $key = 'c:'.substr($padded, $start, $n);
                        $counts[$key] = ($counts[$key] ?? 0) + 1;
                    }
                }
            }
        }

        return $counts;
    }
}
