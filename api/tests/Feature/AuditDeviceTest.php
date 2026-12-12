<?php

use App\Models\AuditLog;
use App\Models\User;

/*
 * The audit log says where a request came from and on what device, so a
 * sign-in from somewhere the owner never signs in from can be told apart from
 * the owner's own.
 */

const PHONE_BROWSER = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

it('records the IP address and the device on a sign-in row', function () {
    $this->withHeaders(['User-Agent' => PHONE_BROWSER])
        ->withServerVariables(['REMOTE_ADDR' => '203.0.113.24'])
        ->postJson('/api/v1/auth/login', ['email' => 'owner@biztrack.local', 'password' => 'biztrack1'])
        ->assertOk();

    $owner = User::where('email', 'owner@biztrack.local')->first();
    $row = AuditLog::where('action', 'user.logged_in')->where('user_id', $owner->id)->latest('id')->first();

    expect($row->ip_address)->toBe('203.0.113.24')
        ->and($row->user_agent)->toBe(PHONE_BROWSER);
});

it('shows the IP address and the device to the super admin reading the log', function () {
    $this->withHeaders(['User-Agent' => PHONE_BROWSER])
        ->postJson('/api/v1/auth/login', ['email' => 'owner@biztrack.local', 'password' => 'biztrack1'])
        ->assertOk();

    $token = loginToken('admin@biztrack.local');

    $rows = collect($this->withToken($token)->getJson('/api/v1/admin/audit-logs?action=user.logged_in')
        ->assertOk()->json('data'));

    expect($rows->pluck('user_agent'))->toContain(PHONE_BROWSER)
        ->and($rows->first())->toHaveKeys(['ip_address', 'user_agent']);
});

it('cuts a device header longer than 500 characters instead of failing the request', function () {
    $this->withHeaders(['User-Agent' => str_repeat('x', 5000)])
        ->postJson('/api/v1/auth/login', ['email' => 'owner@biztrack.local', 'password' => 'biztrack1'])
        ->assertOk();

    expect(mb_strlen(AuditLog::where('action', 'user.logged_in')->latest('id')->value('user_agent')))->toBe(500);
});
