<?php

use App\Models\Application;
use App\Models\ApplicationDocument;
use App\Models\AuditLog;
use App\Models\Business;
use App\Models\DocumentType;
use App\Models\PermitType;
use App\Models\User;
use App\Models\WizardDraft;
use App\Support\Audit;
use Illuminate\Support\Facades\File;

/*
 * Audit Log 1 — keep removed records (Ken's checklist, 27 September 2026).
 *
 * Every delete or retire copies the record, as it stood, into the audit row's
 * `snapshot`, and the super admin's audit screen can ask for "Removed" only:
 * the deletions, which a retire is not (see the TC052 section below).
 * Before this a removal wrote an action name and at most a couple of fields —
 * `document.removed` carried nothing — so what was deleted had no answer once
 * the row was gone.
 */

function removalRow(string $action, string $type, int $id): AuditLog
{
    return AuditLog::where('action', $action)
        ->where('auditable_type', $type)
        ->where('auditable_id', $id)
        ->latest('id')
        ->firstOrFail();
}

function ownersDraft(): Application
{
    $owner = User::where('email', 'owner@biztrack.local')->firstOrFail();
    $business = Business::where('owner_user_id', $owner->id)->firstOrFail();

    $app = Application::create([
        'business_id' => $business->id,
        'applicant_user_id' => $owner->id,
        'application_type' => 'new',
        'status' => 'draft',
    ]);
    $app->permitTypes()->attach(PermitType::where('code', 'BUSINESS')->value('id'), ['status' => 'not_started']);

    return $app;
}

function draftDocument(Application $app): ApplicationDocument
{
    return ApplicationDocument::create([
        'application_id' => $app->id,
        'document_type_id' => DocumentType::where('code', 'DTI_SEC_CDA')->value('id'),
        'original_filename' => 'dti-certificate.pdf',
        'stored_path' => 'private/documents/none/dti.pdf',
        'mime_type' => 'application/pdf',
        'size_bytes' => 2048,
    ]);
}

it('keeps a deleted draft, with its documents and permit types, in the audit log', function () {
    $app = ownersDraft();
    draftDocument($app);

    test()->withHeaders(authAs('owner@biztrack.local'))
        ->deleteJson("/api/v1/applications/{$app->id}")->assertOk();

    $snapshot = removalRow('application.draft_deleted', Application::class, $app->id)->snapshot;

    expect($snapshot['id'])->toBe($app->id)
        ->and($snapshot['status'])->toBe('draft')
        ->and($snapshot['business_id'])->toBe($app->business_id)
        ->and($snapshot['documents'])->toHaveCount(1)
        ->and($snapshot['documents'][0]['original_filename'])->toBe('dti-certificate.pdf')
        ->and(collect($snapshot['permit_types'] ?? $snapshot['permitTypes'])->pluck('code')->all())->toBe(['BUSINESS']);
});

/*
 * The unfinished draft beside it on the Drafts page, behind the same dialog,
 * left no trace when deleted (checklist, Audit Log 1, re-check).
 */
function ownersUnfinishedDraft(): WizardDraft
{
    return WizardDraft::create([
        'user_id' => User::where('email', 'owner@biztrack.local')->value('id'),
        'application_type' => 'new',
        'title' => 'Corner sari-sari store',
        'payload' => ['business' => ['name' => 'Corner sari-sari store']],
    ]);
}

it('keeps a deleted unfinished draft, answers and all, in the audit log', function () {
    $draft = ownersUnfinishedDraft();

    test()->withHeaders(authAs('owner@biztrack.local'))
        ->deleteJson("/api/v1/wizard-drafts/{$draft->id}")->assertNoContent();

    expect(WizardDraft::find($draft->id))->toBeNull();

    $row = removalRow('wizard_draft.deleted', WizardDraft::class, $draft->id);
    expect($row->user_id)->toBe($draft->user_id)
        ->and($row->snapshot['title'])->toBe('Corner sari-sari store')
        ->and($row->snapshot['application_type'])->toBe('new')
        ->and($row->snapshot['payload'])->toBe(['business' => ['name' => 'Corner sari-sari store']]);

    // And it is what the super admin's "Removed" view lists.
    $removed = collect(test()->withHeaders(authAs('admin@biztrack.local'))
        ->getJson('/api/v1/admin/audit-logs?removed=1')->assertOk()->json('data'));
    expect($removed->firstWhere('id', $row->id))->not->toBeNull();
});

it('does not call an unfinished draft removed when the wizard drops it for the real draft', function () {
    $draft = ownersUnfinishedDraft();

    test()->withHeaders(authAs('owner@biztrack.local'))
        ->deleteJson("/api/v1/wizard-drafts/{$draft->id}?superseded=1")->assertNoContent();

    expect(WizardDraft::find($draft->id))->toBeNull()
        ->and(AuditLog::where('action', 'wizard_draft.deleted')->where('auditable_id', $draft->id)->exists())->toBeFalse()
        ->and(AuditLog::where('action', 'wizard_draft.superseded')->where('auditable_id', $draft->id)->exists())->toBeTrue()
        ->and(AuditLog::where('action', 'wizard_draft.superseded')->where('auditable_id', $draft->id)->value('snapshot'))->toBeNull();
});

it('keeps a removed document row in the audit log', function () {
    $app = ownersDraft();
    $doc = draftDocument($app);

    test()->withHeaders(authAs('owner@biztrack.local'))
        ->deleteJson("/api/v1/applications/{$app->id}/documents/{$doc->id}")->assertOk();

    expect(ApplicationDocument::find($doc->id))->toBeNull();

    $snapshot = removalRow('document.removed', ApplicationDocument::class, $doc->id)->snapshot;
    expect($snapshot)->toMatchArray([
        'id' => $doc->id,
        'application_id' => $app->id,
        'original_filename' => 'dti-certificate.pdf',
        'size_bytes' => 2048,
    ]);
});

it('keeps a deactivated account as it stood, roles included, and never its password', function () {
    $officer = User::where('email', 'fire@biztrack.local')->firstOrFail();

    test()->withHeaders(authAs('admin@biztrack.local'))
        ->postJson("/api/v1/admin/users/{$officer->id}/toggle-active")->assertOk();

    $snapshot = removalRow('user.toggle_active', User::class, $officer->id)->snapshot;

    // The state BEFORE the retire — the copy is of the account that was taken
    // out of use, not of the switched-off one.
    expect($snapshot['is_active'])->toBeTrue()
        ->and($snapshot['email'])->toBe('fire@biztrack.local')
        ->and(collect($snapshot['roles'])->pluck('name')->all())->toContain('fire_inspector')
        ->and($snapshot)->not->toHaveKey('password')
        ->and($snapshot)->not->toHaveKey('remember_token');
});

it('writes no snapshot when an account is reactivated, because nothing was removed', function () {
    $inactive = User::where('email', 'inactive@biztrack.local')->firstOrFail();

    test()->withHeaders(authAs('admin@biztrack.local'))
        ->postJson("/api/v1/admin/users/{$inactive->id}/toggle-active")->assertOk();

    expect(removalRow('user.toggle_active', User::class, $inactive->id)->snapshot)->toBeNull();
});

it('keeps a blacklisted business, with its address, as it stood before the blacklisting', function () {
    $business = Business::where('status', 'active')->whereHas('address')->firstOrFail();

    test()->withHeaders(authAs('admin@biztrack.local'))
        ->postJson("/api/v1/admin/businesses/{$business->id}/status", [
            'status' => 'blacklisted',
            'reason' => 'Operating without a fire safety certificate.',
        ])->assertOk();

    $snapshot = removalRow('business.status_changed', Business::class, $business->id)->snapshot;

    expect($snapshot['status'])->toBe('active')
        ->and($snapshot['name'])->toBe($business->name)
        ->and($snapshot['address']['barangay_id'])->toBe($business->address->barangay_id);

    // The certificates the blacklisting suspended are each kept as they stood.
    $suspended = AuditLog::where('action', 'permit.suspended')->get()
        ->filter(fn (AuditLog $row) => ($row->changes['business_id'] ?? null) === $business->id);
    foreach ($suspended as $row) {
        expect($row->snapshot['status'])->toBe('active')
            ->and($row->snapshot['business_id'])->toBe($business->id);
    }
});

it('does not treat flagging a business as a removal', function () {
    $business = Business::where('status', 'active')->firstOrFail();

    test()->withHeaders(authAs('admin@biztrack.local'))
        ->postJson("/api/v1/admin/businesses/{$business->id}/status", [
            'status' => 'flagged',
            'reason' => 'Watch for renewal.',
        ])->assertOk();

    expect(removalRow('business.status_changed', Business::class, $business->id)->snapshot)->toBeNull();
});

it('lets the audit screen ask for removals only, and hands back the snapshot', function () {
    $app = ownersDraft();
    test()->withHeaders(authAs('owner@biztrack.local'))
        ->deleteJson("/api/v1/applications/{$app->id}")->assertOk();

    // And one ordinary change that removes nothing, which the filter must drop.
    $flagged = Business::where('status', 'active')->firstOrFail();
    test()->withHeaders(authAs('admin@biztrack.local'))
        ->postJson("/api/v1/admin/businesses/{$flagged->id}/status", ['status' => 'flagged', 'reason' => 'Watch.'])
        ->assertOk();

    $rows = test()->withHeaders(authAs('admin@biztrack.local'))
        ->getJson('/api/v1/admin/audit-logs?removed=1&per_page=200')
        ->assertOk()
        ->json('data');

    expect($rows)->not->toBeEmpty()
        ->and(collect($rows)->every(fn ($r) => is_array($r['snapshot'])))->toBeTrue()
        ->and(collect($rows)->firstWhere('auditable_id', $app->id)['snapshot']['id'])->toBe($app->id);

    expect(collect($rows)->pluck('auditable_id')->all())->not->toContain($flagged->id);

    // The unfiltered trail still carries it.
    $all = test()->getJson('/api/v1/admin/audit-logs?per_page=200')->assertOk()->json('data');
    expect(collect($all)->contains(fn ($r) => $r['action'] === 'business.status_changed' && $r['snapshot'] === null))->toBeTrue();
});

/*
 * -- "Removed" is decided by the action, not by the copy ---------------------
 *
 * Manuscript Appendix 4, TC052, Run 1 (14 December 2026): the super admin's
 * Audit Logs tagged a business suspension, the permit suspensions it caused
 * and an account deactivation "Removed", and showed each record under "The
 * record as it stood before it was removed". Nothing had been deleted. Those
 * changes keep a copy of the record as it stood on purpose (Audit Log 1), and
 * the screen and the "Removed" filter both read any copy as a deletion.
 *
 * A row is a removal when its action deleted the record (Audit::REMOVALS).
 * Every other copy is the record as it stood before that change.
 */
function suspendABusinessAndDeactivateAnOfficer(): array
{
    $business = Business::where('status', 'active')
        ->whereHas('permits', fn ($q) => $q->where('status', 'active'))
        ->firstOrFail();
    test()->withHeaders(authAs('admin@biztrack.local'))
        ->postJson("/api/v1/admin/businesses/{$business->id}/status", [
            'status' => 'suspended',
            'reason' => 'Verified complaints from the public',
        ])->assertOk();

    $officer = User::where('email', 'fire@biztrack.local')->firstOrFail();
    test()->withHeaders(authAs('admin@biztrack.local'))
        ->postJson("/api/v1/admin/users/{$officer->id}/toggle-active")->assertOk();

    return [$business, $officer];
}

it('lists only real deletions under Removed, not the suspensions and deactivations that keep a copy', function () {
    $app = ownersDraft();
    test()->withHeaders(authAs('owner@biztrack.local'))
        ->deleteJson("/api/v1/applications/{$app->id}")->assertOk();

    suspendABusinessAndDeactivateAnOfficer();

    // Each change did keep its copy: that copy is what was mistaken for a removal.
    foreach (['business.status_changed', 'permit.suspended', 'user.toggle_active'] as $action) {
        expect(AuditLog::where('action', $action)->whereNotNull('snapshot')->exists())->toBeTrue();
    }

    $actions = collect(test()->withHeaders(authAs('admin@biztrack.local'))
        ->getJson('/api/v1/admin/audit-logs?removed=1&per_page=200')
        ->assertOk()
        ->json('data'))->pluck('action')->unique()->values();

    expect($actions->all())->toContain('application.draft_deleted')
        ->not->toContain('business.status_changed')
        ->not->toContain('permit.suspended')
        ->not->toContain('user.toggle_active');
    expect($actions->diff(Audit::REMOVALS)->all())->toBe([]);
});

it('tells the screen which rows are removals, and hands back the before-copy of a change', function () {
    $app = ownersDraft();
    test()->withHeaders(authAs('owner@biztrack.local'))
        ->deleteJson("/api/v1/applications/{$app->id}")->assertOk();

    [$business, $officer] = suspendABusinessAndDeactivateAnOfficer();

    $rows = collect(test()->withHeaders(authAs('admin@biztrack.local'))
        ->getJson('/api/v1/admin/audit-logs?per_page=200')
        ->assertOk()
        ->json('data'));
    $row = fn (string $action, string $type, int $id) => $rows->first(
        fn ($r) => $r['action'] === $action && $r['auditable_type'] === $type && $r['auditable_id'] === $id,
    );

    $deleted = $row('application.draft_deleted', Application::class, $app->id);
    expect($deleted['removed'])->toBeTrue()
        ->and($deleted['snapshot']['id'])->toBe($app->id);

    // The suspension: not a removal, its copy is the business before it, and
    // its details say what changed.
    $suspension = $row('business.status_changed', Business::class, $business->id);
    expect($suspension['removed'])->toBeFalse()
        ->and($suspension['snapshot']['status'])->toBe('active')
        ->and($suspension['changes'])->toMatchArray([
            'from' => 'active',
            'to' => 'suspended',
            'reason' => 'Verified complaints from the public',
        ]);

    $permits = $rows->where('action', 'permit.suspended');
    expect($permits)->not->toBeEmpty();
    foreach ($permits as $permit) {
        expect($permit['removed'])->toBeFalse()
            ->and($permit['snapshot']['status'])->toBe('active');
    }

    $deactivation = $row('user.toggle_active', User::class, $officer->id);
    expect($deactivation['removed'])->toBeFalse()
        ->and($deactivation['snapshot']['is_active'])->toBeTrue()
        ->and($deactivation['changes']['is_active'])->toBeFalse();
});

/*
 * The list is kept by hand, so a deletion added later through Audit::removed()
 * under a new action key would keep its copy and never be listed. Read off the
 * source rather than trusted. Equality, not inclusion, so a retire or
 * suspension added to the list by mistake fails here too.
 */
it('counts as removals exactly the actions written through Audit::removed()', function () {
    $written = collect(File::allFiles(app_path()))
        ->flatMap(fn ($file) => preg_match_all("/Audit::removed\(\s*'([a-z_.]+)'/", $file->getContents(), $m) ? $m[1] : [])
        ->unique()->sort()->values()->all();

    expect($written)->toBe(collect(Audit::REMOVALS)->sort()->values()->all());
});
