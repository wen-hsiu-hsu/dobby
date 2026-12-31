<?php

namespace App\Models;

use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;

#[Fillable(['name', 'default_courts', 'guest_fee', 'location', 'rental_count', 'court_hourly_price', 'price_per_person', 'refund_per_person', 'balance', 'note'])]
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

    /** Notion 的「場租總金額」公式。每次租 2 小時，所以乘 2。 */
    public function totalCourtFee(): float
    {
        // rental_count 是 numeric(4,1)（有 12.5、12.6），浮點尾數收掉
        return round($this->default_courts * (float) $this->rental_count * $this->court_hourly_price * 2, 1);
    }

    public function members(): BelongsToMany
    {
        return $this->belongsToMany(Member::class, 'season_members');
    }

    public function seasonMembers(): HasMany
    {
        return $this->hasMany(SeasonMember::class);
    }
}
