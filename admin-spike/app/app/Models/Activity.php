<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Activity extends Model
{
    protected $guarded = [];

    protected $casts = ['date' => 'date'];

    public function registrations(): HasMany
    {
        return $this->hasMany(Registration::class);
    }
}
