<?php

namespace Tests\Feature;

use App\Models\Member;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;
use Tests\TestCase;

class MergeMembersTest extends TestCase
{
    use CreatesDomainRows, RefreshDatabase;

    public function test_every_reference_and_the_line_account_move_to_the_target(): void
    {
        $account = $this->member('LINE 暱稱', [
            'line_user_id' => 'Uaccount', 'line_display_name' => 'LINE 暱稱', 'message_count' => 5,
        ]);
        $this->setArrays($account, '{Cgroup1,Cgroup2}', '{Rroom1}');
        $roster = $this->member('球友甲', ['message_count' => 2]);
        $this->setArrays($roster, '{Cgroup2}', '{}');
        DB::table('members')->update(['updated_at' => '2000-01-01 00:00:00+08']);

        $activity = $this->activity('2027-01-02');
        $season = $this->season('2027-Q1', $account);
        DB::table('leaves')->insert(['activity_id' => $activity->id, 'member_id' => $account->id]);
        DB::table('guests')->insert(['activity_id' => $activity->id, 'member_id' => $account->id, 'seq' => 1]);
        DB::table('transactions')->insert(['occurred_on' => '2027-01-01', 'category' => '季租繳費', 'income' => 100,
            'member_id' => $account->id, 'season_id' => $season->id]);

        $account->mergeInto($roster);

        $this->assertNull(Member::find($account->id));
        foreach (['season_members', 'leaves', 'guests', 'transactions'] as $table) {
            $this->assertSame([$roster->id], DB::table($table)->pluck('member_id')->all(), $table);
        }
        $merged = DB::table('members')->find($roster->id);
        $this->assertSame('球友甲', $merged->name);
        $this->assertSame('Uaccount', $merged->line_user_id);
        $this->assertSame('LINE 暱稱', $merged->line_display_name);
        $this->assertSame(7, $merged->message_count);
        $this->assertEqualsCanonicalizing(['Cgroup1', 'Cgroup2'], explode(',', trim($merged->line_groups, '{}')));
        $this->assertSame('{Rroom1}', $merged->line_rooms);
        $this->assertStringStartsNotWith('2000-', $merged->updated_at);
    }

    public function test_collisions_keep_one_season_and_leave_row_and_every_guest(): void
    {
        $from = $this->member('球友乙');
        $into = $this->member('球友甲');
        $both = $this->activity('2027-01-02');
        $onlyFrom = $this->activity('2027-01-09');
        $this->season('2027-Q1', $from, $into);
        foreach ([[$both, $from], [$both, $into], [$onlyFrom, $from]] as [$activity, $member]) {
            DB::table('leaves')->insert(['activity_id' => $activity->id, 'member_id' => $member->id]);
        }
        foreach ([[$both, $into, 1], [$both, $into, 3], [$both, $from, 1], [$both, $from, 2], [$onlyFrom, $from, 2]] as [$activity, $member, $seq]) {
            DB::table('guests')->insert(['activity_id' => $activity->id, 'member_id' => $member->id, 'seq' => $seq]);
        }

        $from->mergeInto($into);

        $this->assertSame([$into->id], DB::table('season_members')->pluck('member_id')->all());
        $this->assertSame(
            [[$both->id, $into->id], [$onlyFrom->id, $into->id]],
            DB::table('leaves')->orderBy('activity_id')->get()->map(fn ($row) => [$row->activity_id, $row->member_id])->all(),
        );
        $this->assertSame(
            [[$both->id, 1], [$both->id, 3], [$both->id, 4], [$both->id, 5], [$onlyFrom->id, 1]],
            DB::table('guests')->where('member_id', $into->id)->orderBy('activity_id')->orderBy('seq')->get()
                ->map(fn ($row) => [$row->activity_id, $row->seq])->all(),
        );
        $this->assertSame(5, DB::table('guests')->count());
    }

    public function test_a_target_without_a_name_takes_the_source_name_and_admin_is_kept(): void
    {
        $roster = $this->member('球友甲', ['is_admin' => true]);
        $account = $this->member(null, ['line_user_id' => 'Uaccount', 'line_display_name' => 'LINE 暱稱']);

        $roster->mergeInto($account);

        $merged = Member::findOrFail($account->id);
        $this->assertSame('球友甲', $merged->name);
        $this->assertSame('Uaccount', $merged->line_user_id);
        $this->assertSame('LINE 暱稱', $merged->line_display_name);
        $this->assertTrue($merged->is_admin);
    }

    public function test_the_source_line_account_replaces_the_targets(): void
    {
        $new = $this->member(null, ['line_user_id' => 'Unew', 'line_display_name' => '新帳號']);
        $old = $this->member('球友甲', ['line_user_id' => 'Uold', 'line_display_name' => '舊帳號']);

        $new->mergeInto($old);

        $merged = Member::findOrFail($old->id);
        $this->assertSame(['Unew', '新帳號'], [$merged->line_user_id, $merged->line_display_name]);
    }

    public function test_merging_into_itself_or_a_deleted_member_changes_nothing(): void
    {
        $member = $this->member('球友甲');
        $gone = $this->member('球友乙');
        DB::table('members')->where('id', $gone->id)->delete();

        foreach ([$member, $gone] as $target) {
            try {
                $member->mergeInto($target);
                $this->fail('expected the merge to be refused');
            } catch (InvalidArgumentException) {
                $this->assertNotNull(Member::find($member->id));
            }
        }
    }

    private function setArrays(Member $member, string $groups, string $rooms): void
    {
        DB::table('members')->where('id', $member->id)->update(['line_groups' => $groups, 'line_rooms' => $rooms]);
    }
}
