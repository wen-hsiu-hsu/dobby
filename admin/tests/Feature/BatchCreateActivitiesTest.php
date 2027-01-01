<?php

namespace Tests\Feature;

use App\Filament\Resources\Activities\Pages\ListActivities;
use App\Models\Activity;
use App\Models\User;
use Filament\Forms\Components\CheckboxList;
use Filament\Forms\Components\Select;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Livewire\Livewire;
use Tests\TestCase;

class BatchCreateActivitiesTest extends TestCase
{
    use CreatesDomainRows, RefreshDatabase;

    /** 2027-Q2 的 13 個星期六 */
    private const Q2_SATURDAYS = [
        '2027-04-03', '2027-04-10', '2027-04-17', '2027-04-24', '2027-05-01', '2027-05-08', '2027-05-15',
        '2027-05-22', '2027-05-29', '2027-06-05', '2027-06-12', '2027-06-19', '2027-06-26',
    ];

    protected function setUp(): void
    {
        parent::setUp();

        $this->actingAs(User::factory()->make());
        $this->travelTo('2027-01-01 12:00:00');
    }

    public function test_the_button_sits_next_to_new_activity(): void
    {
        Livewire::test(ListActivities::class)
            ->assertActionExists('batchCreate')
            ->assertActionHasLabel('batchCreate', '批次新增')
            ->assertActionExists('create');
    }

    public function test_only_created_seasons_are_offered_and_the_latest_one_without_activities_is_preselected(): void
    {
        $q1 = $this->season('2027-Q1');
        $q2 = $this->season('2027-Q2');
        $q3 = $this->season('2027-Q3');
        // 匯入的舊名稱對不到季度，列出來也建不出星期六
        $this->season('2023-Q4-2');
        $this->activity('2027-01-09', ['season_id' => $q1->id]);
        // 用日期判斷有沒有活動，不看 season_id
        $this->activity('2027-07-03');

        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->assertSchemaComponentExists('season_id', checkComponentUsing: fn (Select $field): bool => $field->getOptions() === [
                $q3->id => '2027-Q3', $q2->id => '2027-Q2', $q1->id => '2027-Q1',
            ])
            ->assertActionDataSet(['season_id' => $q2->id]);
    }

    public function test_a_season_that_has_already_ended_is_not_preselected(): void
    {
        // 匯入的舊資料可能整季沒有活動列
        $this->season('2026-Q4');
        $q1 = $this->season('2027-Q1');
        $this->activity('2027-01-02');

        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->assertActionDataSet(['season_id' => null])
            ->assertSchemaComponentExists('season_id', checkComponentUsing: fn (Select $field): bool => array_key_exists($q1->id, $field->getOptions()));

        // 還沒結束的季度（今天在這一季裡）沒有活動就會預選
        Activity::query()->delete();
        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->assertActionDataSet(['season_id' => $q1->id]);
    }

    public function test_a_season_with_only_a_non_saturday_activity_counts_as_having_activities(): void
    {
        $this->season('2027-Q2');
        $this->activity('2027-05-14');

        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->assertActionDataSet(['season_id' => null]);
    }

    public function test_switching_the_season_clears_the_checked_saturdays(): void
    {
        $q2 = $this->season('2027-Q2');
        $q3 = $this->season('2027-Q3');

        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->setActionData(['season_id' => $q2->id, 'paused' => ['2027-04-03']])
            ->setActionData(['season_id' => $q3->id])
            ->assertActionDataSet(['paused' => []])
            ->assertMountedActionModalSee('07/03');
    }

    public function test_no_season_is_preselected_when_every_season_has_activities(): void
    {
        $this->season('2027-Q1');
        $this->activity('2027-01-09');

        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->assertActionDataSet(['season_id' => null]);
    }

    public function test_it_creates_every_saturday_of_the_season_as_play_from_20_to_22_with_courts_left_to_the_season(): void
    {
        $season = $this->season('2027-Q2');

        Livewire::test(ListActivities::class)
            ->callAction('batchCreate', data: ['season_id' => $season->id])
            ->assertHasNoActionErrors()
            ->assertNotified('新增 13 場、略過 0 場');

        $rows = DB::table('activities')->orderBy('date')->get();
        $this->assertSame(self::Q2_SATURDAYS, $rows->pluck('date')->all());
        foreach ($rows as $row) {
            $this->assertSame(['20:00:00', '22:00:00', '打球', null, $season->id], [
                $row->start_time, $row->end_time, $row->type, $row->courts, $row->season_id,
            ]);
        }
    }

    public function test_the_checkboxes_list_every_saturday_and_checked_ones_become_paused(): void
    {
        $season = $this->season('2027-Q2');

        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->assertSchemaComponentExists('paused', checkComponentUsing: fn (CheckboxList $field): bool => array_keys($field->getOptions()) === self::Q2_SATURDAYS)
            ->setActionData(['paused' => ['2027-04-03', '2027-06-26']])
            ->callMountedAction()
            ->assertHasNoActionErrors();

        $this->assertSame(
            ['2027-04-03', '2027-06-26'],
            Activity::query()->where('type', '打球暫停')->orderBy('date')->pluck('date')->map->toDateString()->all(),
        );
        $this->assertSame(11, Activity::query()->where('type', '打球')->count());
        $this->assertSame($season->id, Activity::query()->where('type', '打球暫停')->value('season_id'));
    }

    public function test_the_week_count_compares_with_the_seasons_rental_count_and_a_mismatch_only_warns(): void
    {
        $season = $this->season('2027-Q2');

        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->assertMountedActionModalSee('打球 13 週／季租設定 13 次')
            ->assertMountedActionModalDontSee('對不上')
            ->setActionData(['paused' => ['2027-05-01']])
            ->assertMountedActionModalSee('打球 12 週／季租設定 13 次，對不上')
            ->callMountedAction()
            ->assertHasNoActionErrors()
            ->assertNotified('新增 13 場、略過 0 場');

        $season->update(['rental_count' => 12.5]);
        Activity::query()->delete();

        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->assertMountedActionModalSee('打球 13 週／季租設定 12.5 次，對不上');
    }

    public function test_dates_that_already_have_an_activity_are_skipped_not_overwritten(): void
    {
        $season = $this->season('2027-Q2');
        $this->activity('2027-04-10', ['type' => '打球暫停', 'start_time' => '19:00', 'courts' => 3, 'note' => '球館維修']);
        $this->activity('2027-05-15');

        Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            // 這一季已經有活動，不會預選，要自己選
            ->assertActionDataSet(['season_id' => null])
            ->setActionData(['season_id' => $season->id])
            ->assertSchemaComponentExists('paused', checkComponentUsing: fn (CheckboxList $field): bool => $field->getOptions()['2027-04-10'] === '04/10（已有打球暫停）'
                && $field->isOptionDisabled('2027-04-10', '04/10（已有打球暫停）')
                && ! $field->isOptionDisabled('2027-04-03', '04/03'))
            // 已有的照原本類型算：04/10 是暫停，所以是 12 週
            ->assertMountedActionModalSee('打球 12 週／季租設定 13 次')
            ->setActionData(['paused' => ['2027-04-03']])
            ->callMountedAction()
            ->assertHasNoActionErrors()
            ->assertNotified('新增 11 場、略過 2 場');

        $this->assertDatabaseCount('activities', 13);
        $this->assertDatabaseHas('activities', [
            'date' => '2027-04-10', 'type' => '打球暫停', 'start_time' => '19:00:00', 'courts' => 3, 'note' => '球館維修', 'season_id' => null,
        ]);
        $this->assertDatabaseHas('activities', ['date' => '2027-05-15', 'type' => '打球', 'season_id' => null]);
        $this->assertDatabaseHas('activities', ['date' => '2027-04-03', 'type' => '打球暫停', 'season_id' => $season->id]);
    }

    public function test_a_checked_date_created_elsewhere_before_submitting_is_skipped_not_rejected(): void
    {
        $season = $this->season('2027-Q2');

        $page = Livewire::test(ListActivities::class)
            ->mountAction('batchCreate')
            ->setActionData(['paused' => ['2027-04-10']]);
        // 視窗開著時，另一位管理員先建了這一天
        $this->activity('2027-04-10', ['note' => '別人建的']);

        $page->callMountedAction()
            ->assertHasNoActionErrors()
            ->assertNotified('新增 12 場、略過 1 場');
        $this->assertDatabaseHas('activities', ['date' => '2027-04-10', 'type' => '打球', 'note' => '別人建的', 'season_id' => null]);
        $this->assertSame($season->id, Activity::query()->whereDate('date', '2027-04-03')->value('season_id'));
    }

    public function test_a_date_outside_the_season_is_rejected(): void
    {
        $season = $this->season('2027-Q2');

        Livewire::test(ListActivities::class)
            ->callAction('batchCreate', data: ['season_id' => $season->id, 'paused' => ['2027-07-03']])
            ->assertHasActionErrors(['paused.0']);
        $this->assertDatabaseCount('activities', 0);
    }

    public function test_running_it_twice_creates_nothing_the_second_time(): void
    {
        $season = $this->season('2027-Q2');

        Livewire::test(ListActivities::class)->callAction('batchCreate', data: ['season_id' => $season->id]);
        Livewire::test(ListActivities::class)
            ->callAction('batchCreate', data: ['season_id' => $season->id])
            ->assertNotified('新增 0 場、略過 13 場');

        $this->assertDatabaseCount('activities', 13);
    }
}
