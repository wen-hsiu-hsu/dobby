<?php

namespace Tests\Feature;

use App\Filament\Pages\UnpaidMembers;
use App\Filament\Resources\Transactions\Pages\CreateTransaction;
use App\Models\Member;
use App\Models\Season;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Livewire\Livewire;
use Tests\TestCase;

class UnpaidMembersTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        $this->actingAs(User::factory()->make());
        // 跟 bot（遷移計畫 P5）共用的案例。compose 把 repo 的 db/ 掛在 /db，CI 直接在 repo 裡
        DB::unprepared(file_get_contents(base_path('../db/fixtures/owe-cases.sql')));
    }

    /** @return array<int, string> 畫面上列出的名字 */
    private function listed(): array
    {
        return Livewire::test(UnpaidMembers::class)->instance()->getTableRecords()
            ->map(fn (Member $member): string => $member->displayName())->sort()->values()->all();
    }

    public function test_the_list_is_exactly_the_shared_fixtures_unpaid_names(): void
    {
        $expected = json_decode(file_get_contents(base_path('../db/fixtures/owe-cases.expected.json')), true)['unpaid'];
        sort($expected);

        $this->assertSame($expected, $this->listed());
        Livewire::test(UnpaidMembers::class)
            ->assertSee('未繳費 '.count($expected).' 人')
            ->assertSee($expected)
            ->assertDontSee(['球友乙', '球友丙', '球友辛', '球友壬']);
    }

    public function test_each_row_names_only_the_seasons_still_owed(): void
    {
        $page = Livewire::test(UnpaidMembers::class);

        $description = fn (string $name): string => $page->instance()->getTable()->getColumn('member')
            ->record(Member::query()->where('name', $name)->with(['seasonMembers' => fn ($query) => $query->unpaid()->with('season')])->sole())
            ->getDescriptionBelow();

        $this->assertSame('未繳：2027-Q1', $description('球友甲'));
    }

    public function test_recording_a_season_fee_takes_the_member_off_the_list(): void
    {
        $member = Member::query()->where('name', '球友甲')->sole();

        Livewire::test(CreateTransaction::class)
            ->fillForm([
                'category' => '季租繳費', 'income' => 2600, 'member_id' => $member->id,
                'season_id' => Season::query()->where('name', '2027-Q1')->value('id'),
            ])
            ->call('create')
            ->assertHasNoFormErrors();

        $this->assertNotContains('球友甲', $this->listed());
        $this->assertContains('球友丁', $this->listed());
    }

    public function test_when_everyone_has_paid_the_page_says_so(): void
    {
        DB::table('season_members')->delete();

        Livewire::test(UnpaidMembers::class)->assertSee(['未繳費 0 人', '全部繳清']);
    }
}
