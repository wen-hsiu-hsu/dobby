<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

#[Fillable(['occurred_on', 'category', 'income', 'expense', 'member_id', 'payer_text', 'season_id', 'note'])]
class Transaction extends Model
{
    public const SEASON_FEE = '季租繳費';

    /** 跟資料表的 CHECK 一樣（admin/database/migrations 的 transactions）。 */
    public const CATEGORIES = ['雜項', '贊助', '零打', self::SEASON_FEE, '設備/耗材', '場地費', '退款'];

    /** 只有這兩個項目能連到某一季（資料表的 CHECK）。 */
    public const SEASON_LINKED = [self::SEASON_FEE, '場地費'];

    public $timestamps = false;

    protected static function booted(): void
    {
        // 改項目後，原本連的季度要清掉，否則撞 CHECK
        static::saving(function (self $transaction): void {
            if (! in_array($transaction->category, self::SEASON_LINKED, true)) {
                $transaction->season_id = null;
            }
        });
    }

    /** Notion 的「金額」公式。 */
    public function amount(): int
    {
        return $this->income - $this->expense;
    }

    /** Notion 的「付款 - 人 / 明細」公式：有付款人用付款人，沒有才用付款明細。 */
    public function payerLabel(): ?string
    {
        return $this->member?->displayName() ?? $this->payer_text;
    }

    public function member(): BelongsTo
    {
        return $this->belongsTo(Member::class);
    }

    public function season(): BelongsTo
    {
        return $this->belongsTo(Season::class);
    }

    protected function casts(): array
    {
        return [
            'occurred_on' => 'date:Y-m-d',
            'income' => 'integer',
            'expense' => 'integer',
            'member_id' => 'integer',
            'season_id' => 'integer',
        ];
    }
}
