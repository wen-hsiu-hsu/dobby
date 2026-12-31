<?php

namespace App\Models;

use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

#[Fillable(['date', 'start_time', 'end_time', 'type', 'season_id', 'courts', 'note'])]
class Activity extends Model
{
    public const TYPES = ['打球' => '打球', '打球暫停' => '打球暫停'];

    public $timestamps = false;

    /** 今天起第一個還沒有活動的星期六（今天是星期六就從今天算）。暫停週也有活動列，算已排定。 */
    public static function nextFreeSaturday(): CarbonImmutable
    {
        $day = CarbonImmutable::today();
        if (! $day->isSaturday()) {
            $day = $day->next(CarbonInterface::SATURDAY);
        }
        $taken = static::query()->whereDate('date', '>=', $day)->pluck('date')
            ->mapWithKeys(fn (CarbonInterface $date) => [$date->toDateString() => true]);
        while ($taken->has($day->toDateString())) {
            $day = $day->addWeek();
        }

        return $day;
    }

    /**
     * 這場活動的季租成員。跟 bot 一樣用活動日決定季度，不看 season_id（ADR 0008）。
     *
     * @return array<int, int>
     */
    public function seasonMemberIds(): array
    {
        return once(fn (): array => Season::forDate($this->date)?->members()->pluck('members.id')->all() ?? []);
    }

    /** 暫停週不收零打和請假（跟 bot 一樣，管理員也不行）；已經有的可以刪。 */
    public function isPaused(): bool
    {
        return $this->type === '打球暫停';
    }

    public function season(): BelongsTo
    {
        return $this->belongsTo(Season::class);
    }

    public function guests(): HasMany
    {
        return $this->hasMany(Guest::class);
    }

    public function leaves(): HasMany
    {
        return $this->hasMany(Leave::class);
    }

    protected function casts(): array
    {
        // 帶格式的 date cast：預設的 toJSON 會換成 UTC，表單讀回來會少一天。
        return ['date' => 'date:Y-m-d', 'courts' => 'integer'];
    }
}
