<?php

namespace Tests\Feature;

use App\Filament\Resources\PaymentMethods\Pages\CreatePaymentMethod;
use App\Filament\Resources\PaymentMethods\Pages\EditPaymentMethod;
use App\Filament\Resources\PaymentMethods\Pages\ListPaymentMethods;
use App\Models\PaymentMethod;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Livewire\Livewire;
use Tests\TestCase;

class PaymentMethodPagesTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        $this->actingAs(User::factory()->make());
    }

    /** bot 的 findAll() 用的排序 */
    private function botOrder(): array
    {
        return DB::table('payment_methods')->orderBy('sort_order')->orderBy('id')->pluck('name')->all();
    }

    public function test_a_new_method_goes_last_and_empty_fields_are_null(): void
    {
        PaymentMethod::create(['name' => '匯款', 'account' => '000-111', 'sort_order' => 4]);

        Livewire::test(CreatePaymentMethod::class)
            ->fillForm(['name' => '現金', 'account' => '', 'note' => ''])
            ->call('create')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('payment_methods', ['name' => '現金', 'account' => null, 'note' => null, 'sort_order' => 5]);
        $this->assertSame(['匯款', '現金'], $this->botOrder());
    }

    public function test_dragging_reorders_what_the_bot_reads(): void
    {
        $bank = PaymentMethod::create(['name' => '匯款']);
        $pay = PaymentMethod::create(['name' => '行動支付']);
        $cash = PaymentMethod::create(['name' => '現金']);

        Livewire::test(ListPaymentMethods::class)
            ->assertCanSeeTableRecords([$bank, $pay, $cash], inOrder: true)
            ->call('reorderTable', [(string) $cash->id, (string) $bank->id, (string) $pay->id]);

        $this->assertSame(['現金', '匯款', '行動支付'], $this->botOrder());
        Livewire::test(ListPaymentMethods::class)->assertCanSeeTableRecords([$cash, $bank, $pay], inOrder: true);
    }

    public function test_editing_the_account_keeps_the_position(): void
    {
        $bank = PaymentMethod::create(['name' => '匯款', 'account' => '000-111']);
        PaymentMethod::create(['name' => '現金']);

        Livewire::test(EditPaymentMethod::class, ['record' => $bank->id])
            ->fillForm(['account' => '  999-888  '])
            ->call('save')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('payment_methods', ['id' => $bank->id, 'account' => '999-888', 'sort_order' => 1]);
        $this->assertSame(['匯款', '現金'], $this->botOrder());
    }

    public function test_a_page_opened_before_a_reorder_can_still_be_saved_but_not_after_another_edit(): void
    {
        $bank = PaymentMethod::create(['name' => '匯款', 'account' => '000-111']);
        $page = Livewire::test(EditPaymentMethod::class, ['record' => $bank->id]);
        DB::table('payment_methods')->where('id', $bank->id)->update(['sort_order' => 9]);

        $page->fillForm(['note' => '週日前'])->call('save')->assertHasNoFormErrors();
        $this->assertDatabaseHas('payment_methods', ['id' => $bank->id, 'note' => '週日前', 'sort_order' => 9]);

        DB::table('payment_methods')->where('id', $bank->id)->update(['account' => '555-666']);
        $page->fillForm(['note' => '舊畫面'])->call('save')->assertNotified('這筆資料剛被改過');

        $this->assertDatabaseHas('payment_methods', ['id' => $bank->id, 'account' => '555-666', 'note' => '週日前']);
    }
}
