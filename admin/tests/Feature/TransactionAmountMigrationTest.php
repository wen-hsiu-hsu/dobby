<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class TransactionAmountMigrationTest extends TestCase
{
    use RefreshDatabase;

    public function test_income_and_expense_merge_into_one_signed_amount_and_split_back(): void
    {
        $migration = require database_path('migrations/2027_01_02_000001_merge_transaction_income_and_expense.php');
        // 回到合併前的兩欄。Postgres 的 DDL 也在測試的 transaction 裡，跑完會還原
        $migration->down();
        $rows = [['income' => 2600, 'expense' => 0], ['income' => 0, 'expense' => 10400], ['income' => 0, 'expense' => 0]];
        foreach ($rows as $row) {
            DB::table('transactions')->insert(['occurred_on' => '2027-01-02', 'category' => '雜項', ...$row]);
        }

        $migration->up();
        $this->assertSame([2600, -10400, 0], DB::table('transactions')->orderBy('id')->pluck('amount')->all());

        $migration->down();
        $this->assertSame($rows, DB::table('transactions')->orderBy('id')->get(['income', 'expense'])->map(fn ($row) => (array) $row)->all());
    }
}
