<?php

namespace Tests\Feature;

use App\Filament\Resources\Activities\Pages\CreateActivity;
use App\Filament\Resources\Activities\Pages\EditActivity;
use App\Filament\Resources\Activities\Pages\ListActivities;
use App\Filament\Resources\Activities\RelationManagers\GuestsRelationManager;
use App\Filament\Resources\Activities\RelationManagers\LeavesRelationManager;
use App\Models\Activity;
use App\Models\Guest;
use App\Models\User;
use Filament\Actions\CreateAction;
use Filament\Actions\DeleteAction;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Livewire\Livewire;
use Tests\TestCase;

class ActivityPagesTest extends TestCase
{
    use CreatesDomainRows, RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        $this->actingAs(User::factory()->make());
        // 星期四；下一個星期六是 2027-01-02
        $this->travelTo('2026-12-31 12:00:00');
    }

    public function test_prefill_takes_the_next_saturday_without_an_activity(): void
    {
        $this->assertSame('2027-01-02', Activity::nextFreeSaturday()->toDateString());

        $this->activity('2027-01-02');
        $this->activity('2027-01-09', ['type' => '打球暫停']);
        $this->activity('2027-01-23');

        $this->assertSame('2027-01-16', Activity::nextFreeSaturday()->toDateString());
    }

    public function test_prefill_on_a_saturday_starts_from_today(): void
    {
        $this->travelTo('2027-01-02 23:00:00');

        $this->assertSame('2027-01-02', Activity::nextFreeSaturday()->toDateString());
    }

    public function test_the_new_activity_form_is_prefilled_and_saves_as_is(): void
    {
        $season = $this->season('2027-Q1');
        $this->activity('2027-01-02');

        Livewire::test(CreateActivity::class)
            ->assertSchemaStateSet([
                'date' => '2027-01-09',
                'type' => '打球',
                'start_time' => '20:00',
                'end_time' => '22:00',
                'courts' => 2,
                'season_id' => $season->id,
            ])
            ->call('create')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('activities', [
            'date' => '2027-01-09', 'type' => '打球', 'start_time' => '20:00:00', 'end_time' => '22:00:00',
            'courts' => 2, 'season_id' => $season->id,
        ]);
    }

    public function test_changing_the_date_picks_that_quarters_season(): void
    {
        $q1 = $this->season('2027-Q1');
        $q2 = $this->season('2027-Q2');

        Livewire::test(CreateActivity::class)
            ->assertSchemaStateSet(['season_id' => $q1->id])
            ->fillForm(['date' => '2027-04-03'])
            ->assertSchemaStateSet(['season_id' => $q2->id]);
    }

    public function test_a_taken_date_and_an_end_before_start_are_form_errors(): void
    {
        $this->activity('2027-01-02');

        Livewire::test(CreateActivity::class)
            ->fillForm(['date' => '2027-01-02', 'start_time' => '22:00', 'end_time' => '20:00'])
            ->call('create')
            ->assertHasFormErrors(['date', 'end_time']);
    }

    public function test_editing_keeps_the_date(): void
    {
        $activity = $this->activity('2027-01-02', ['courts' => null]);

        Livewire::test(EditActivity::class, ['record' => $activity->id])
            ->assertSchemaStateSet(['date' => '2027-01-02', 'courts' => null])
            ->fillForm(['note' => '改一下備註'])
            ->call('save')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('activities', ['id' => $activity->id, 'date' => '2027-01-02', 'note' => '改一下備註', 'courts' => null]);
    }

    public function test_the_list_shows_today_onward_nearest_first_and_the_past_newest_first(): void
    {
        $older = $this->activity('2026-12-19');
        $lastWeek = $this->activity('2026-12-26');
        $later = $this->activity('2027-01-09');
        $today = $this->activity('2026-12-31');

        Livewire::test(ListActivities::class)
            ->assertCanSeeTableRecords([$today, $later], inOrder: true)
            ->assertCanNotSeeTableRecords([$older, $lastWeek])
            ->set('activeTab', 'past')
            ->assertCanSeeTableRecords([$lastWeek, $older], inOrder: true)
            ->assertCanNotSeeTableRecords([$today, $later]);
    }

    public function test_guests_are_added_numbered_and_removed_from_the_activity_page(): void
    {
        $member = $this->member('球友甲');
        $this->season('2027-Q1', $member);
        $activity = $this->activity('2027-01-02');
        $page = Livewire::test(GuestsRelationManager::class, ['ownerRecord' => $activity, 'pageClass' => EditActivity::class]);

        $page->callTableAction(CreateAction::class, data: ['member_id' => $member->id])
            ->callTableAction(CreateAction::class, data: ['member_id' => $member->id])
            ->assertHasNoTableActionErrors()
            ->assertSee(['球友甲的朋友', '球友甲的朋友 (2)', '零打（2 位）']);

        $page->callTableAction(DeleteAction::class, Guest::query()->where('seq', 1)->sole())
            ->assertSee('零打（1 位）');

        $this->assertSame([1], Guest::query()->pluck('seq')->all());
    }

    public function test_a_paused_activity_takes_no_new_guests_or_leaves_but_old_ones_can_be_removed(): void
    {
        $member = $this->member('球友甲');
        $this->season('2027-Q1', $member);
        $activity = $this->activity('2027-01-02', ['type' => '打球暫停']);
        $guest = Guest::addFor($activity, $member->id);

        Livewire::test(GuestsRelationManager::class, ['ownerRecord' => $activity, 'pageClass' => EditActivity::class])
            ->assertTableActionHidden(CreateAction::class)
            ->callTableAction(DeleteAction::class, $guest);
        Livewire::test(LeavesRelationManager::class, ['ownerRecord' => $activity, 'pageClass' => EditActivity::class])
            ->assertTableActionHidden(CreateAction::class)
            ->assertSee('打球暫停，不能新增請假');

        $this->assertDatabaseCount('guests', 0);
    }

    public function test_the_date_cannot_move_to_a_quarter_where_someone_on_leave_is_not_a_season_member(): void
    {
        $member = $this->member('球友甲');
        $this->season('2027-Q1', $member);
        $this->season('2027-Q2');
        $activity = $this->activity('2027-03-27');
        $activity->leaves()->create(['member_id' => $member->id]);
        $page = Livewire::test(EditActivity::class, ['record' => $activity->id]);

        $page->fillForm(['date' => '2027-04-03'])
            ->call('save')
            ->assertHasFormErrors(['date']);
        $page->fillForm(['date' => '2027-03-20'])
            ->call('save')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('activities', ['id' => $activity->id, 'date' => '2027-03-20']);
    }

    public function test_only_season_members_not_yet_on_leave_can_be_given_leave(): void
    {
        $member = $this->member('球友甲');
        $outsider = $this->member('球友乙');
        $this->season('2027-Q1', $member);
        $activity = $this->activity('2027-01-02');
        $page = Livewire::test(LeavesRelationManager::class, ['ownerRecord' => $activity, 'pageClass' => EditActivity::class]);

        $page->callTableAction(CreateAction::class, data: ['member_id' => $outsider->id])
            ->assertHasTableActionErrors(['member_id']);
        $page->unmountTableAction()
            ->callTableAction(CreateAction::class, data: ['member_id' => $member->id])
            ->assertHasNoTableActionErrors()
            ->assertSee('請假（1 人）');
        $page->callTableAction(CreateAction::class, data: ['member_id' => $member->id])
            ->assertHasTableActionErrors(['member_id']);

        $this->assertDatabaseCount('leaves', 1);
        $this->assertDatabaseHas('leaves', ['activity_id' => $activity->id, 'member_id' => $member->id]);
    }

    public function test_cancelling_a_leave_asks_about_the_leave_not_deleting_the_member(): void
    {
        $member = $this->member('球友甲');
        $this->season('2027-Q1', $member);
        $activity = $this->activity('2027-01-02');
        $leave = $activity->leaves()->create(['member_id' => $member->id]);

        $page = Livewire::test(LeavesRelationManager::class, ['ownerRecord' => $activity, 'pageClass' => EditActivity::class])
            ->mountTableAction(DeleteAction::class, $leave);
        $action = $page->instance()->getMountedAction();
        $this->assertSame('幫「球友甲」銷假？', (string) $action->getModalHeading());
        $this->assertStringNotContainsString('刪除', (string) $action->getModalHeading());
        $page->callMountedTableAction();

        $this->assertDatabaseCount('leaves', 0);
        $this->assertDatabaseHas('members', ['id' => $member->id]);
    }
}
