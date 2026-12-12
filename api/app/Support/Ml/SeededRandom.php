<?php

namespace App\Support\Ml;

/**
 * A small, seeded random number generator owned by the caller.
 *
 * PHP's mt_srand() seeds ONE generator for the whole process, so a dataset
 * generator and a training loop that both seeded it would silently share and
 * disturb each other's sequence — and anything else in the request that drew a
 * random number would too. A training run has to be repeatable to be reported:
 * the same seed must give the same split, the same shuffles and therefore the
 * same model and the same metrics. This generator is private to whoever holds it.
 *
 * Mulberry32: tiny, fast and well distributed for this use. Not for anything
 * that needs to be unpredictable.
 */
final class SeededRandom
{
    private int $state;

    public function __construct(int $seed)
    {
        $this->state = $seed & 0xFFFFFFFF;
    }

    /** A float in [0, 1). */
    public function next(): float
    {
        $this->state = ($this->state + 0x6D2B79F5) & 0xFFFFFFFF;
        $t = $this->state;
        $t = $this->mul32($t ^ ($t >> 15), $t | 1);
        $t ^= ($t + $this->mul32($t ^ ($t >> 7), $t | 61)) & 0xFFFFFFFF;

        return (($t ^ ($t >> 14)) & 0xFFFFFFFF) / 4294967296.0;
    }

    /** An integer in [min, max]. */
    public function int(int $min, int $max): int
    {
        return $min + (int) floor($this->next() * ($max - $min + 1));
    }

    /**
     * @template T
     *
     * @param  list<T>  $items
     * @return T
     */
    public function pick(array $items): mixed
    {
        return $items[$this->int(0, count($items) - 1)];
    }

    /** Fisher–Yates, in place. */
    public function shuffle(array &$items): void
    {
        $items = array_values($items);
        for ($i = count($items) - 1; $i > 0; $i--) {
            $j = $this->int(0, $i);
            [$items[$i], $items[$j]] = [$items[$j], $items[$i]];
        }
    }

    /** 32-bit multiply that stays in 32 bits on a 64-bit PHP. */
    private function mul32(int $a, int $b): int
    {
        $a &= 0xFFFFFFFF;
        $b &= 0xFFFFFFFF;
        $low = (($a & 0xFFFF) * $b) & 0xFFFFFFFF;
        $high = ((($a >> 16) * $b) & 0xFFFF) << 16;

        return ($low + $high) & 0xFFFFFFFF;
    }
}
