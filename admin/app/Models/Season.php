<?php

namespace App\Models;

use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;

class Season extends Model
{
    public $timestamps = false;

    /** 跟 bot 的 getSeasonNameForDate（src/utils/date-utils.ts）同一個規則。 */
    public static function nameForDate(CarbonInterface $date): string
    {
        return $date->year.'-Q'.$date->quarter;
    }

    public static function forDate(CarbonInterface $date): ?self
    {
        return static::query()->where('name', static::nameForDate($date))->first();
    }

    public function members(): BelongsToMany
    {
        return $this->belongsToMany(Member::class, 'season_members');
    }
}
