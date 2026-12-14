<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class AuditLog extends Model
{
    protected $fillable = [
        'user_id', 'action', 'auditable_type', 'auditable_id', 'changes', 'ip_address',
        // The record as it stood before the action: one deleted (Audit::removed())
        // or one a change took out of use, such as a suspension (Audit::snapshot()).
        'snapshot',
    ];

    protected $casts = ['changes' => 'array', 'snapshot' => 'array'];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
