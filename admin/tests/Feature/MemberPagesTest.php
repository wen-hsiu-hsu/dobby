<?php

namespace Tests\Feature;

use App\Filament\Resources\Members\MemberResource;
use App\Filament\Resources\Members\Pages\EditMember;
use App\Filament\Resources\Members\Pages\ListMembers;
use App\Models\Member;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Livewire\Livewire;
use Tests\TestCase;

class MemberPagesTest extends TestCase
{
    use CreatesDomainRows, RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        $this->actingAs(User::factory()->make());
    }

    public function test_the_list_is_searchable_by_roster_name_and_line_name(): void
    {
        $roster = $this->member('球友甲');
        $account = $this->member(null, ['line_user_id' => 'U1', 'line_display_name' => 'LINE 暱稱']);

        Livewire::test(ListMembers::class)
            ->searchTable('球友甲')
            ->assertCanSeeTableRecords([$roster])
            ->assertCanNotSeeTableRecords([$account])
            ->searchTable('暱稱')
            ->assertCanSeeTableRecords([$account])
            ->assertCanNotSeeTableRecords([$roster]);
    }

    public function test_saving_a_member_stores_the_admin_switch_and_a_blank_name_as_null(): void
    {
        $member = $this->member('球友甲', ['line_user_id' => 'U1', 'line_display_name' => 'LINE 暱稱']);
        $this->travel(1)->minutes();

        Livewire::test(EditMember::class, ['record' => $member->id])
            ->fillForm(['name' => '  ', 'is_admin' => true])
            ->call('save')
            ->assertHasNoFormErrors();

        $saved = Member::findOrFail($member->id);
        $this->assertNull($saved->name);
        $this->assertTrue($saved->is_admin);
        $this->assertSame('U1', $saved->line_user_id);
        $this->assertTrue($saved->updated_at->gt($member->updated_at));
    }

    public function test_a_roster_name_cannot_be_used_twice(): void
    {
        $this->member('球友甲');
        $other = $this->member('球友乙');

        Livewire::test(EditMember::class, ['record' => $other->id])
            ->fillForm(['name' => '球友甲 '])
            ->call('save')
            ->assertHasFormErrors(['name']);
    }

    public function test_a_member_without_a_line_name_keeps_a_roster_name(): void
    {
        $member = $this->member('球友甲');

        Livewire::test(EditMember::class, ['record' => $member->id])
            ->fillForm(['name' => ' '])
            ->call('save')
            ->assertHasFormErrors(['name' => 'required']);
    }

    public function test_merging_two_line_accounts_warns_that_one_is_dropped(): void
    {
        $new = $this->member(null, ['line_user_id' => 'U1', 'line_display_name' => '新帳號']);
        $linked = $this->member('球友甲', ['line_user_id' => 'U2']);
        $roster = $this->member('球友乙');

        Livewire::test(EditMember::class, ['record' => $new->id])
            ->mountAction('merge')
            ->setActionData(['target_id' => $roster->id])
            ->assertSchemaComponentHidden('account_warning')
            ->setActionData(['target_id' => $linked->id])
            ->assertSchemaComponentVisible('account_warning');
    }

    public function test_the_merge_action_moves_the_member_and_opens_the_target(): void
    {
        $account = $this->member(null, ['line_user_id' => 'U1', 'line_display_name' => 'LINE 暱稱']);
        $roster = $this->member('球友甲');

        Livewire::test(EditMember::class, ['record' => $account->id])
            ->callAction('merge', data: ['target_id' => $roster->id])
            ->assertHasNoActionErrors()
            ->assertRedirect(MemberResource::getUrl('edit', ['record' => $roster]));

        $this->assertNull(Member::find($account->id));
        $this->assertSame('U1', Member::findOrFail($roster->id)->line_user_id);
    }
}
