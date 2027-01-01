<?php

namespace App\Models;

use Carbon\CarbonImmutable;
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

    /**
     * 名稱是用活動日找季度的鑰匙（nameForDate）。有報名、收支，或這一季已經有活動時改名，
     * 那些資料就對不回這一季（例如有請假的人變得能移除報名），所以只有還沒用到的季度能改名。
     */
    public function isInUse(): bool
    {
        // 匯入的舊名稱對不到日期，一律當成用過、不給改
        $start = $this->quarterStart();
        if ($start === null) {
            return true;
        }

        return $this->seasonMembers()->exists()
            || Transaction::query()->where('season_id', $this->id)->exists()
            || Activity::query()
                ->where('season_id', $this->id)
                ->orWhere(fn ($query) => $query->where('date', '>=', $start)->where('date', '<', $start->addMonths(3)))
                ->exists();
    }

    /** 名稱對應的季度第一天（2027-Q2 → 2027-04-01）。匯入的舊名稱可能不是這個格式（正式資料有 2023-Q4-2），回 null。 */
    public function quarterStart(): ?CarbonImmutable
    {
        if (! preg_match('/^(20\d{2})-Q([1-4])$/', $this->getOriginal('name'), $match)) {
            return null;
        }

        return CarbonImmutable::create((int) $match[1], ((int) $match[2] - 1) * 3 + 1, 1);
    }

    /**
     * 這一季的每個星期六；名稱對不到季度時是空的。
     *
     * @return list<CarbonImmutable>
     */
    public function saturdays(): array
    {
        $start = $this->quarterStart();
        if ($start === null) {
            return [];
        }
        $end = $start->addMonths(3);
        $days = [];
        for ($day = $start->isSaturday() ? $start : $start->next(CarbonInterface::SATURDAY); $day < $end; $day = $day->addWeek()) {
            $days[] = $day;
        }

        return $days;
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
