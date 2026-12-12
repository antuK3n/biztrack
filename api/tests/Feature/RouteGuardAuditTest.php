<?php

use App\Http\Middleware\EnsureDebugPanelOpen;
use Illuminate\Auth\Middleware\Authenticate;
use Illuminate\Routing\Route as RouteDefinition;
use Illuminate\Support\Facades\Route;

/*
 * Every API route must say who may call it.
 *
 * Broken access control is the first risk in the security register: one
 * route added without a sign-in check would hand its data to anyone on the
 * internet, and nothing on the page would show it. This test reads the route
 * table itself, so a new route fails the suite until it either sits behind a
 * sign-in token or is added to the short list below on purpose.
 *
 * Two guards count besides a token. The debug panel answers 404 unless the
 * caller is the super admin and the panel's timed switch is open
 * (EnsureDebugPanelOpen). The KwikPay callback carries no token because the
 * payment provider calls it; its signature is checked in the controller.
 */
const PUBLIC_API_ROUTES = [
    // Signing in, signing up and getting back in: reached before there is a token.
    'GET api/v1/auth/email/verify/{id}/{hash}',
    'POST api/v1/auth/forgot-password',
    'POST api/v1/auth/login',
    'POST api/v1/auth/login/code',
    'POST api/v1/auth/login/code/resend',
    'POST api/v1/auth/register',
    'POST api/v1/auth/reset-password',
    'GET api/v1/auth/sign-in-options',
    // Public information shown before sign-in.
    'GET api/v1/barangays',
    'GET api/v1/office-hours',
    // Anyone holding a printed permit can check it is genuine (the QR code).
    'GET api/v1/verify/{permit_number}',
    // Called by the payment provider; the signature is its authentication.
    'POST api/v1/payments/kwikpay/callback',
];

function guardOf(RouteDefinition $route): ?string
{
    $middleware = app('router')->gatherRouteMiddleware($route);

    foreach ($middleware as $name) {
        if (str_starts_with($name, Authenticate::class.':sanctum')) {
            return 'token';
        }
        if ($name === EnsureDebugPanelOpen::class) {
            return 'debug-panel';
        }
    }

    return null;
}

/** @return list<string> "METHOD uri" for every API route, HEAD folded into GET. */
function apiRoutesWhere(callable $keep): array
{
    return collect(Route::getRoutes()->getRoutes())
        ->filter(fn (RouteDefinition $r) => str_starts_with($r->uri(), 'api/'))
        ->filter($keep)
        ->map(fn (RouteDefinition $r) => collect($r->methods())->reject(fn ($m) => $m === 'HEAD')->first().' '.$r->uri())
        ->values()
        ->all();
}

it('puts every API route behind a sign-in token unless it is listed as public', function () {
    $unguarded = apiRoutesWhere(fn (RouteDefinition $r) => guardOf($r) === null);

    expect(array_values(array_diff($unguarded, PUBLIC_API_ROUTES)))->toBe([]);
});

it('keeps the public list honest: each listed route exists and has no token guard', function () {
    $unguarded = apiRoutesWhere(fn (RouteDefinition $r) => guardOf($r) === null);

    expect(array_values(array_diff(PUBLIC_API_ROUTES, $unguarded)))->toBe([]);
});

it('refuses a request with no token on every guarded route that reads or changes data', function () {
    $guarded = collect(Route::getRoutes()->getRoutes())
        ->filter(fn (RouteDefinition $r) => str_starts_with($r->uri(), 'api/') && guardOf($r) === 'token');

    $answered = [];
    foreach ($guarded as $route) {
        $method = collect($route->methods())->reject(fn ($m) => $m === 'HEAD')->first();
        // Any value the route accepts will do: the sign-in check runs before
        // the record is looked up. A route that limits a part of its address
        // (`->where('format', 'csv|xlsx|pdf')`) gets a value it matches, or the
        // router answers 404 before the guard is ever reached.
        $uri = '/'.preg_replace_callback('/\{([^}?]+)\??\}/', function ($m) use ($route) {
            $pattern = $route->wheres[$m[1]] ?? null;
            if ($pattern === null) {
                return '1';
            }
            foreach (['1', 'a', 'csv', 'pdf', 'summary'] as $candidate) {
                if (preg_match('#^(?:'.$pattern.')$#', $candidate)) {
                    return $candidate;
                }
            }

            return '1';
        }, $route->uri());
        $status = $this->json($method, $uri)->status();
        if ($status !== 401) {
            $answered[] = "{$method} {$route->uri()} answered {$status}";
        }
    }

    expect($guarded->count())->toBeGreaterThan(100)
        ->and($answered)->toBe([]);
});
