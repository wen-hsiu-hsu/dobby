<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

#[Fillable(['line_user_id', 'name', 'line_display_name', 'is_admin', 'message_count'])]
class Member extends Model
{
    /** 顯示名跟 bot 一樣：名冊名優先，沒有才用 LINE 名稱。 */
    public function displayName(): string
    {
        return $this->name ?? $this->line_display_name ?? '（未命名）';
    }

    public function seasonMembers(): HasMany
    {
        return $this->hasMany(SeasonMember::class);
    }

    /** 下拉選單用：沒有名冊名的標出來，才分得出「名冊上的人」和「只有 LINE 帳號的人」。 */
    public function optionLabel(): string
    {
        return $this->name ?? $this->displayName().'（LINE 名稱）';
    }

    /**
     * 選單用的 [id => 標籤]。
     *
     * @param  array<int, int>  $except
     * @param  array<int, int>|null  $only
     * @return array<int, string>
     */
    public static function options(array $except = [], ?array $only = null): array
    {
        return static::query()
            ->whereKeyNot($except)
            ->when($only !== null, fn ($query) => $query->whereKey($only))
            ->orderByRaw('COALESCE(name, line_display_name), id')
            ->get()
            ->mapWithKeys(fn (self $member) => [$member->id => $member->optionLabel()])
            ->all();
    }

    /**
     * 把這位成員併進 $target：零打、請假、季租報名、收支和 LINE 帳號都搬過去，然後刪掉自己。
     * 名冊名以 $target 的為準（它沒有才沿用自己的）；LINE 帳號以被併的這一邊為準（這邊沒有才保留
     * $target 的；通常是剛加進來、要連到名冊的那個帳號）。任一邊是管理員就保留管理員。
     */
    public function mergeInto(self $target): void
    {
        if ($target->is($this)) {
            throw new InvalidArgumentException('不能把成員併進自己');
        }

        DB::transaction(function () use ($target): void {
            // 照 id 順序鎖兩列：擋住同時新增到這兩個人的資料，反方向同時合併也不會死結。
            $rows = DB::table('members')->whereIn('id', [$this->id, $target->id])
                ->orderBy('id')->lockForUpdate()->get()->keyBy('id');
            $from = $rows->get($this->id);
            $into = $rows->get($target->id);
            if ($from === null || $into === null) {
                throw new InvalidArgumentException('成員已經不存在，可能剛被合併過');
            }

            // 同一季、同一場活動兩邊都有的，留 $target 那一列（唯一鍵）。
            foreach (['season_members' => 'season_id', 'leaves' => 'activity_id'] as $table => $column) {
                DB::table($table)->where('member_id', $from->id)
                    ->whereIn($column, DB::table($table)->where('member_id', $into->id)->select($column))
                    ->delete();
                DB::table($table)->where('member_id', $from->id)->update(['member_id' => $into->id]);
            }

            // 零打一列是一位，全部保留：接在 $target 在同一場的最大編號後面。
            DB::update(<<<'SQL'
                UPDATE guests SET member_id = ?, seq = moved.seq
                FROM (
                    SELECT id, row_number() OVER (PARTITION BY activity_id ORDER BY seq)
                        + COALESCE((SELECT max(t.seq) FROM guests t WHERE t.activity_id = s.activity_id AND t.member_id = ?), 0) AS seq
                    FROM guests s WHERE s.member_id = ?
                ) moved
                WHERE guests.id = moved.id
                SQL, [$into->id, $into->id, $from->id]);

            DB::table('transactions')->where('member_id', $from->id)->update(['member_id' => $into->id]);

            // 先刪再寫：line_user_id、name 是唯一鍵。
            DB::table('members')->where('id', $from->id)->delete();

            $takesAccount = $from->line_user_id !== null;
            DB::update(<<<'SQL'
                UPDATE members SET
                    line_user_id = ?,
                    name = ?,
                    line_display_name = ?,
                    is_admin = ?,
                    line_groups = ARRAY(SELECT DISTINCT unnest(line_groups || ?::text[])),
                    line_rooms = ARRAY(SELECT DISTINCT unnest(line_rooms || ?::text[])),
                    message_count = message_count + ?,
                    updated_at = now()
                WHERE id = ?
                SQL, [
                $from->line_user_id ?? $into->line_user_id,
                $into->name ?? $from->name,
                $takesAccount
                    ? ($from->line_display_name ?? $into->line_display_name)
                    : ($into->line_display_name ?? $from->line_display_name),
                $into->is_admin || $from->is_admin ? 'true' : 'false',
                $from->line_groups,
                $from->line_rooms,
                $from->message_count,
                $into->id,
            ]);
        });
    }

    protected function casts(): array
    {
        return ['is_admin' => 'boolean', 'message_count' => 'integer'];
    }
}
