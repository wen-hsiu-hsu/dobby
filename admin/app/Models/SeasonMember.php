<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Attributes\Scope;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Query\Builder as QueryBuilder;

/** 一個人報名一季。列的 id 是加入順序。 */
#[Fillable(['season_id', 'member_id'])]
class SeasonMember extends Model
{
    public $timestamps = false;

    /**
     * 這一季還沒繳：沒有「同一個人、同一季、季租繳費」的收支。全後台只有這裡定義「未繳」，
     * bot 的 owe（遷移計畫 P5）要照同一個條件，兩邊都用 db/fixtures/owe-cases.sql 驗。
     */
    #[Scope]
    protected function unpaid(Builder $query): void
    {
        $query->whereNotExists(fn (QueryBuilder $paid) => $paid->from('transactions')
            ->whereColumn('transactions.member_id', 'season_members.member_id')
            ->whereColumn('transactions.season_id', 'season_members.season_id')
            ->where('transactions.category', Transaction::SEASON_FEE));
    }

    /**
     * 這一季今天以後的請假。有的話不能移除報名：非季租成員的請假會讓名額多算一個
     *（跟活動改日期時的檢查同一個理由）。
     */
    public function hasUpcomingLeave(): bool
    {
        return Leave::query()
            ->where('member_id', $this->member_id)
            ->whereHas('activity', fn (Builder $query) => $query->whereDate('date', '>=', today()))
            ->with('activity')
            ->get()
            ->contains(fn (Leave $leave): bool => Season::nameForDate($leave->activity->date) === $this->season->name);
    }

    public function season(): BelongsTo
    {
        return $this->belongsTo(Season::class);
    }

    public function member(): BelongsTo
    {
        return $this->belongsTo(Member::class);
    }

    protected function casts(): array
    {
        return ['member_id' => 'integer', 'season_id' => 'integer'];
    }
}
