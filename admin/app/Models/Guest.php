<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Facades\DB;

#[Fillable(['activity_id', 'member_id', 'seq'])]
class Guest extends Model
{
    public $timestamps = false;

    /** 跟 bot 的零打名稱規則一樣（capacity-calculator.ts 的 calculateAddCapacity）。 */
    public static function formatName(string $memberName, bool $isSeasonMember, int $seq): string
    {
        $prefix = $isSeasonMember ? "{$memberName}的朋友" : $memberName;

        return $seq === 1 ? $prefix : "{$prefix} ({$seq})";
    }

    public static function addFor(Activity $activity, int $memberId): self
    {
        return DB::transaction(function () use ($activity, $memberId): self {
            // 鎖活動列，跟遷移後 bot 報名用的鎖同一列（ADR 0026），兩邊不會發出同一個 seq。
            Activity::query()->whereKey($activity->getKey())->lockForUpdate()->firstOrFail();

            $last = $activity->guests()->where('member_id', $memberId)->max('seq');

            return $activity->guests()->create(['member_id' => $memberId, 'seq' => $last + 1]);
        });
    }

    /**
     * 同一個人的零打只差編號，刪任何一列都是少一位。一律刪編號最大的那列（跟 bot 取消一樣），
     * 才不會留下「X的朋友 (2)」卻沒有「X的朋友」。
     */
    public function removeOneOfSameMember(): void
    {
        DB::transaction(function (): void {
            Activity::query()->whereKey($this->activity_id)->lockForUpdate()->firstOrFail();

            static::query()
                ->where('activity_id', $this->activity_id)
                ->where('member_id', $this->member_id)
                ->orderByDesc('seq')
                ->first()
                ?->delete();
        });
    }

    public function displayName(Activity $activity): string
    {
        return static::formatName(
            $this->member->displayName(),
            in_array($this->member_id, $activity->seasonMemberIds(), true),
            $this->seq,
        );
    }

    public function activity(): BelongsTo
    {
        return $this->belongsTo(Activity::class);
    }

    public function member(): BelongsTo
    {
        return $this->belongsTo(Member::class);
    }

    protected function casts(): array
    {
        return ['seq' => 'integer', 'member_id' => 'integer'];
    }
}
