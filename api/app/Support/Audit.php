<?php

namespace App\Support;

use App\Models\AuditLog;
use Illuminate\Database\Eloquent\Collection as EloquentCollection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Request;

/**
 * Every mutating action records an audit row (master plan §5.2). Call
 * Audit::log('application.submitted', $application, ['status' => 'submitted']).
 *
 * A DELETION calls Audit::removed() instead, which also keeps the record
 * itself (see below). A change that takes a record out of use without
 * deleting it — a suspension, a revocation, a deactivation, a retire — calls
 * log() with Audit::snapshot(): it keeps the record as it stood before the
 * change, and it is not a removal.
 */
class Audit
{
    /**
     * The actions that delete a record: the rows the audit screen tags
     * "Removed" and lists under its "Removed" filter. Exactly the actions
     * written through removed(), which a test reads off the source.
     *
     * Decided by the action, not by whether the row kept a copy. Suspending a
     * business, its permits and an officer's account each keep a copy too, and
     * reading any copy as a deletion tagged all three "Removed" although
     * nothing was deleted (manuscript Appendix 4, TC052, Run 1, 14 December
     * 2026). Their copy is the record as it stood before the change.
     *
     * A deletion added under a new action key goes here as well as through
     * removed(); a retire, a suspension or a deactivation never does.
     */
    public const REMOVALS = [
        'amendment.change_withdrawn',
        'application.draft_deleted',
        'assignment.removed',
        'document.removed',
        'wizard_draft.deleted',
    ];

    public static function isRemoval(string $action): bool
    {
        return in_array($action, self::REMOVALS, true);
    }

    /**
     * `$snapshot` is a full copy of the record as it stood before the action:
     * one being deleted, or one a change takes out of use. Pass it through
     * removed() or Audit::snapshot() rather than building one by hand.
     *
     * `$actorId` is for the one moment nobody is signed in yet but we know who
     * is acting: the sign-in itself. Without it a sign-in row carries a null
     * actor and the audit screen shows it as the system's doing. Pass it by
     * name (`actorId: $user->id`) — both extra parameters arrived on separate
     * branches, and a positional id in the snapshot slot is a TypeError.
     */
    public static function log(string $action, ?Model $entity = null, array $changes = [], ?array $snapshot = null, ?int $actorId = null): void
    {
        AuditLog::create([
            'user_id' => $actorId ?? Auth::id(),
            'action' => $action,
            'auditable_type' => $entity ? $entity::class : null,
            'auditable_id' => $entity?->getKey(),
            'changes' => $changes ?: null,
            'snapshot' => $snapshot,
            'ip_address' => Request::ip(),
        ]);
    }

    /**
     * Log a deletion and keep a full copy of what was deleted. Its action
     * belongs in REMOVALS.
     *
     * Ken's checklist, 27 September 2026, "Audit Log 1 — keep removed records".
     * Call it BEFORE the delete, while the row still says what it said: a
     * snapshot taken afterwards records nothing worth a copy.
     *
     * `$with` names child relations to copy alongside — a draft's documents,
     * a business's address — because a row without its children is often not
     * enough to say what was lost. Relations are loaded here if the caller has
     * not already loaded them.
     *
     * The snapshot is `attributesToArray()`, which honours `$hidden`, so a
     * user's password hash and remember token never reach the audit log.
     *
     * @param  list<string>  $with
     */
    public static function removed(string $action, Model $entity, array $changes = [], array $with = []): void
    {
        self::log($action, $entity, $changes, self::snapshot($entity, $with));
    }

    /**
     * The record as a plain array: its own columns plus the named relations.
     *
     * @param  list<string>  $with
     * @return array<string, mixed>
     */
    public static function snapshot(Model $entity, array $with = []): array
    {
        $copy = $entity->attributesToArray();

        foreach ($with as $relation) {
            if (! $entity->relationLoaded($relation)) {
                $entity->load($relation);
            }
            $related = $entity->getRelation($relation);

            $copy[$relation] = match (true) {
                $related instanceof EloquentCollection => $related->map(fn (Model $m) => $m->attributesToArray())->all(),
                $related instanceof Model => $related->attributesToArray(),
                default => null,
            };
        }

        return $copy;
    }
}
