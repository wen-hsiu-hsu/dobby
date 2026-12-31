<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

// 收支只留一個帶正負號的金額：正的是收入，負的是支出。
// Notion 分「收入」「支出」兩欄只是為了串公式，沒有一筆兩欄都有值。
return new class extends Migration
{
    public function up(): void
    {
        DB::statement('ALTER TABLE transactions ADD COLUMN amount integer NOT NULL DEFAULT 0');
        DB::statement('UPDATE transactions SET amount = income - expense');
        DB::statement('ALTER TABLE transactions DROP COLUMN income, DROP COLUMN expense');
    }

    public function down(): void
    {
        DB::statement('ALTER TABLE transactions ADD COLUMN income integer NOT NULL DEFAULT 0, ADD COLUMN expense integer NOT NULL DEFAULT 0');
        DB::statement('UPDATE transactions SET income = greatest(amount, 0), expense = greatest(-amount, 0)');
        DB::statement('ALTER TABLE transactions DROP COLUMN amount');
    }
};
