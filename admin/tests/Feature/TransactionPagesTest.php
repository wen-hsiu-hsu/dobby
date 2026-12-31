<?php

namespace Tests\Feature;

use App\Filament\Resources\Transactions\Pages\CreateTransaction;
use App\Filament\Resources\Transactions\Pages\EditTransaction;
use App\Filament\Resources\Transactions\Pages\ListTransactions;
use App\Models\Transaction;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Livewire\Livewire;
use Tests\TestCase;

class TransactionPagesTest extends TestCase
{
    use CreatesDomainRows, RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        $this->actingAs(User::factory()->make());
        $this->travelTo('2026-12-31 12:00:00');
    }

    private function transaction(string $category, array $attributes = []): Transaction
    {
        return Transaction::create(['occurred_on' => '2027-01-02', 'category' => $category, 'income' => 0, 'expense' => 0, ...$attributes]);
    }

    public function test_the_list_shows_amount_and_payer_or_detail_newest_first(): void
    {
        $member = $this->member('球友甲');
        $season = $this->season('2027-Q1', $member);
        $fee = $this->transaction('季租繳費', ['income' => 2600, 'member_id' => $member->id, 'season_id' => $season->id]);
        // 有付款人就用付款人，付款明細不顯示在那一格
        $both = $this->transaction('零打', ['occurred_on' => '2027-01-09', 'income' => 190, 'member_id' => $member->id, 'payer_text' => '現金']);
        $court = $this->transaction('場地費', ['occurred_on' => '2026-12-01', 'expense' => 10400, 'payer_text' => '示範球館']);

        Livewire::test(ListTransactions::class)
            ->assertCanSeeTableRecords([$both, $fee, $court], inOrder: true)
            ->assertTableColumnStateSet('payer', '球友甲', $fee)
            ->assertTableColumnStateSet('payer', '球友甲', $both)
            ->assertTableColumnStateSet('payer', '示範球館', $court)
            ->assertTableColumnFormattedStateSet('amount', '+2,600', $fee)
            ->assertTableColumnFormattedStateSet('amount', '-10,400', $court);
    }

    public function test_the_list_is_searchable_by_member_detail_and_note_and_filterable_by_category(): void
    {
        $member = $this->member('球友甲');
        $byMember = $this->transaction('零打', ['member_id' => $member->id]);
        $byDetail = $this->transaction('場地費', ['payer_text' => '示範球館']);
        $byNote = $this->transaction('雜項', ['note' => '球友甲代墊的羽球']);
        $other = $this->transaction('贊助');

        Livewire::test(ListTransactions::class)
            ->searchTable('球友甲')
            ->assertCanSeeTableRecords([$byMember, $byNote])
            ->assertCanNotSeeTableRecords([$byDetail, $other])
            ->searchTable('球館')
            ->assertCanSeeTableRecords([$byDetail])
            ->assertCanNotSeeTableRecords([$byMember, $byNote, $other])
            ->searchTable('')
            ->filterTable('category', '贊助')
            ->assertCanSeeTableRecords([$other])
            ->assertCanNotSeeTableRecords([$byMember, $byDetail, $byNote]);
    }

    public function test_a_new_entry_starts_today_and_empty_amounts_are_zero(): void
    {
        Livewire::test(CreateTransaction::class)
            ->assertSchemaStateSet(['occurred_on' => '2026-12-31'])
            ->fillForm(['category' => '雜項', 'expense' => 80, 'payer_text' => '文具行'])
            ->call('create')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('transactions', [
            'occurred_on' => '2026-12-31', 'category' => '雜項', 'income' => 0, 'expense' => 80,
            'member_id' => null, 'payer_text' => '文具行', 'season_id' => null,
        ]);
    }

    public function test_a_season_fee_needs_a_payer_and_a_season(): void
    {
        $this->season('2027-Q1');

        Livewire::test(CreateTransaction::class)
            ->fillForm(['category' => '季租繳費', 'income' => 2600])
            ->call('create')
            ->assertHasFormErrors(['member_id' => 'required', 'season_id' => 'required']);

        $this->assertDatabaseCount('transactions', 0);
    }

    public function test_amounts_cannot_be_negative(): void
    {
        Livewire::test(CreateTransaction::class)
            ->fillForm(['category' => '雜項', 'expense' => -500])
            ->call('create')
            ->assertHasFormErrors(['expense' => 'min']);

        $this->assertDatabaseCount('transactions', 0);
    }

    public function test_a_season_fee_with_no_income_is_refused(): void
    {
        $season = $this->season('2027-Q1');
        $member = $this->member('球友甲');

        foreach ([null, 0] as $income) {
            Livewire::test(CreateTransaction::class)
                ->fillForm(['category' => '季租繳費', 'member_id' => $member->id, 'season_id' => $season->id, 'income' => $income])
                ->call('create')
                ->assertHasFormErrors(['income']);
        }

        $this->assertDatabaseCount('transactions', 0);
    }

    public function test_the_season_field_says_which_seasons_the_payer_still_owes(): void
    {
        $member = $this->member('球友甲');
        $q4 = $this->season('2026-Q4', $member);
        $this->season('2027-Q1', $member);
        $page = Livewire::test(CreateTransaction::class)
            ->fillForm(['category' => '季租繳費', 'member_id' => $member->id])
            ->assertSee('這位還沒繳：2026-Q4、2027-Q1');

        $this->transaction('季租繳費', ['member_id' => $member->id, 'season_id' => $q4->id]);

        $page->fillForm(['member_id' => $member->id])->assertSee('這位還沒繳：2027-Q1')->assertDontSee('2026-Q4、2027-Q1');
    }

    public function test_changing_the_category_drops_the_season_link(): void
    {
        $member = $this->member('球友甲');
        $season = $this->season('2027-Q1', $member);
        $fee = $this->transaction('季租繳費', ['income' => 2600, 'member_id' => $member->id, 'season_id' => $season->id]);

        Livewire::test(EditTransaction::class, ['record' => $fee->id])
            ->assertSchemaStateSet(['season_id' => $season->id])
            ->fillForm(['category' => '贊助'])
            ->call('save')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('transactions', ['id' => $fee->id, 'category' => '贊助', 'season_id' => null]);
    }

    public function test_an_imported_season_fee_without_payer_or_season_can_still_be_edited(): void
    {
        $imported = $this->transaction('季租繳費', ['income' => 2600, 'payer_text' => '匯入的舊資料']);

        Livewire::test(EditTransaction::class, ['record' => $imported->id])
            ->fillForm(['note' => '補一句'])
            ->call('save')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('transactions', ['id' => $imported->id, 'note' => '補一句', 'member_id' => null]);
    }

    public function test_filling_in_an_imported_season_fee_with_no_income_is_refused(): void
    {
        $member = $this->member('球友甲');
        $season = $this->season('2027-Q1', $member);
        $imported = $this->transaction('季租繳費', ['payer_text' => '匯入的舊資料']);

        Livewire::test(EditTransaction::class, ['record' => $imported->id])
            ->fillForm(['member_id' => $member->id, 'season_id' => $season->id])
            ->call('save')
            ->assertHasFormErrors(['income']);

        $this->assertDatabaseHas('transactions', ['id' => $imported->id, 'member_id' => null]);
    }

    public function test_saving_an_entry_opened_before_a_merge_is_refused(): void
    {
        $source = $this->member('阿甲');
        $target = $this->member('球友甲');
        $entry = $this->transaction('零打', ['income' => 190, 'member_id' => $source->id]);
        $stale = Livewire::test(EditTransaction::class, ['record' => $entry->id]);
        $source->mergeInto($target);

        $stale->fillForm(['note' => '舊畫面'])->call('save');

        $this->assertDatabaseHas('transactions', ['id' => $entry->id, 'member_id' => $target->id, 'note' => null]);
    }

    public function test_saving_an_entry_that_changed_after_the_page_opened_is_refused(): void
    {
        $entry = $this->transaction('零打', ['income' => 190]);
        $stale = Livewire::test(EditTransaction::class, ['record' => $entry->id]);
        DB::table('transactions')->where('id', $entry->id)->update(['income' => 200]);

        $stale->fillForm(['note' => '舊畫面'])->call('save')->assertNotified('這筆資料剛被改過');

        $this->assertDatabaseHas('transactions', ['id' => $entry->id, 'income' => 200, 'note' => null]);
    }
}
