<?php

namespace Tests\Feature;

use App\Filament\Resources\Seasons\Pages\CreateSeason;
use App\Filament\Resources\Seasons\Pages\EditSeason;
use App\Filament\Resources\Seasons\Pages\ListSeasons;
use App\Filament\Resources\Seasons\RelationManagers\SeasonMembersRelationManager;
use App\Models\Season;
use App\Models\User;
use Filament\Actions\CreateAction;
use Filament\Actions\DeleteAction;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Livewire\Livewire;
use Tests\TestCase;

class SeasonPagesTest extends TestCase
{
    use CreatesDomainRows, RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        $this->actingAs(User::factory()->make());
        $this->travelTo('2026-12-31 12:00:00');
    }

    public function test_the_list_shows_head_count_and_court_fee_newest_season_first(): void
    {
        $older = $this->season('2026-Q4', $this->member('球友甲'), $this->member('球友乙'));
        $newer = $this->season('2027-Q1');
        // 2 面 × 12.5 次 × 400 × 2
        DB::table('seasons')->where('id', $newer->id)->update(['rental_count' => 12.5]);

        Livewire::test(ListSeasons::class)
            ->assertCanSeeTableRecords([$newer, $older], inOrder: true)
            ->assertTableColumnFormattedStateSet('season_members_count', '2 人', $older)
            ->assertTableColumnFormattedStateSet('season_members_count', '0 人', $newer)
            ->assertTableColumnStateSet('total_court_fee', '20,800', $older)
            ->assertTableColumnStateSet('total_court_fee', '20,000', $newer);
    }

    public function test_a_new_season_is_saved_with_optional_amounts_left_empty(): void
    {
        Livewire::test(CreateSeason::class)
            ->fillForm([
                'name' => '2027-Q2', 'location' => '示範球館', 'rental_count' => 12.5,
                'court_hourly_price' => 450, 'guest_fee' => 190,
            ])
            ->call('create')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('seasons', [
            'name' => '2027-Q2', 'default_courts' => 2, 'rental_count' => 12.5, 'price_per_person' => null,
            'refund_per_person' => null, 'balance' => null, 'note' => null,
        ]);
    }

    public function test_a_second_decimal_in_the_rental_count_is_refused_instead_of_rounded(): void
    {
        Livewire::test(CreateSeason::class)
            ->fillForm([
                'name' => '2027-Q2', 'location' => '示範球館', 'rental_count' => 12.55,
                'court_hourly_price' => 450, 'guest_fee' => 190,
            ])
            ->call('create')
            ->assertHasFormErrors(['rental_count']);
    }

    public function test_the_season_name_must_be_a_quarter_and_not_taken(): void
    {
        $this->season('2027-Q1');
        $page = Livewire::test(CreateSeason::class);

        foreach (['2027Q2', '2027-Q5', '0000-Q1', '下一季', '2027-Q1'] as $name) {
            $page->fillForm(['name' => $name])->call('create')->assertHasFormErrors(['name']);
        }
    }

    public function test_a_season_in_use_cannot_be_renamed(): void
    {
        $enrolled = $this->season('2027-Q1', $this->member('球友甲'));
        $withActivity = $this->season('2027-Q2');
        DB::table('activities')->insert(['date' => '2027-04-10', 'start_time' => '20:00', 'end_time' => '22:00', 'type' => '打球']);

        foreach ([$enrolled, $withActivity] as $season) {
            Livewire::test(EditSeason::class, ['record' => $season->id])
                ->assertFormFieldDisabled('name')
                ->fillForm(['name' => '2027-Q4'])
                ->call('save');

            $this->assertDatabaseHas('seasons', ['id' => $season->id, 'name' => $season->name]);
        }
    }

    public function test_an_unused_season_can_be_renamed_to_fix_a_typo(): void
    {
        $season = $this->season('2027-Q3');

        Livewire::test(EditSeason::class, ['record' => $season->id])
            ->assertFormFieldEnabled('name')
            ->fillForm(['name' => '2027-Q4'])
            ->call('save')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('seasons', ['id' => $season->id, 'name' => '2027-Q4']);
    }

    public function test_an_imported_season_with_a_nonstandard_name_opens_and_saves_with_its_name_locked(): void
    {
        // 正式資料有一季叫 2023-Q4-2（同一季的第二期），也可能有更舊的寫法
        foreach (['2023-Q4-2', '2027Q2'] as $name) {
            $season = $this->season($name);

            Livewire::test(EditSeason::class, ['record' => $season->id])
                ->assertFormFieldDisabled('name')
                ->fillForm(['note' => '補一句'])
                ->call('save')
                ->assertHasNoFormErrors();

            $this->assertDatabaseHas('seasons', ['id' => $season->id, 'name' => $name, 'note' => '補一句']);
        }
    }

    public function test_balance_and_refund_can_be_negative(): void
    {
        $season = $this->season('2027-Q1');

        Livewire::test(EditSeason::class, ['record' => $season->id])
            ->fillForm(['balance' => -350, 'refund_per_person' => 120])
            ->call('save')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('seasons', ['id' => $season->id, 'balance' => -350, 'refund_per_person' => 120]);
    }

    public function test_saving_a_season_that_changed_after_the_page_opened_is_refused(): void
    {
        $season = $this->season('2027-Q1');
        $stale = Livewire::test(EditSeason::class, ['record' => $season->id]);
        DB::table('seasons')->where('id', $season->id)->update(['balance' => 999]);

        $stale->fillForm(['note' => '舊畫面'])->call('save')->assertNotified('這筆資料剛被改過');

        $this->assertDatabaseHas('seasons', ['id' => $season->id, 'balance' => 999, 'note' => null]);
    }

    public function test_several_members_are_enrolled_at_once_and_listed_in_join_order(): void
    {
        $first = $this->member('球友甲');
        $second = $this->member('球友乙');
        $third = $this->member('球友丙');
        $season = $this->season('2027-Q1', $third);
        $page = Livewire::test(SeasonMembersRelationManager::class, ['ownerRecord' => $season, 'pageClass' => EditSeason::class]);

        $page->callTableAction(CreateAction::class, data: ['member_ids' => [$second->id, $first->id]])
            ->assertHasNoTableActionErrors()
            ->assertSee(['報名成員（3 人）']);
        $enrolled = $season->seasonMembers()->orderBy('id')->get();
        $this->assertSame([$third->id, $second->id, $first->id], $enrolled->pluck('member_id')->all());
        $page->assertCanSeeTableRecords($enrolled, inOrder: true);
        // 已經報名的不能再選
        $page->callTableAction(CreateAction::class, data: ['member_ids' => [$first->id]])
            ->assertHasTableActionErrors();

        $this->assertDatabaseCount('season_members', 3);
    }

    public function test_an_enrollment_is_removed_unless_the_member_still_has_an_upcoming_leave(): void
    {
        $onLeave = $this->member('球友甲');
        $pastLeave = $this->member('球友乙');
        $season = $this->season('2027-Q1', $onLeave, $pastLeave);
        $this->travelTo('2027-01-10 12:00:00');
        $this->activity('2027-01-02')->leaves()->create(['member_id' => $pastLeave->id]);
        $this->activity('2027-01-16')->leaves()->create(['member_id' => $onLeave->id]);
        $page = Livewire::test(SeasonMembersRelationManager::class, ['ownerRecord' => $season, 'pageClass' => EditSeason::class]);

        $page->callTableAction(DeleteAction::class, $season->seasonMembers()->where('member_id', $onLeave->id)->sole())
            ->assertNotified('這位在這一季還有請假');
        $page->unmountTableAction()
            ->callTableAction(DeleteAction::class, $season->seasonMembers()->where('member_id', $pastLeave->id)->sole());

        $this->assertSame([$onLeave->id], Season::findOrFail($season->id)->seasonMembers()->pluck('member_id')->all());
        $this->assertDatabaseHas('members', ['id' => $pastLeave->id]);
    }
}
