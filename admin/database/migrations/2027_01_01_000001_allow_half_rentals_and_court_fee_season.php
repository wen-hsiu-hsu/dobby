<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

// 正式 Notion 的資料：租借次數（單位 2 小時）有半次，例如 12.5；
// 場地費會連到它付的那一季。
return new class extends Migration
{
    public function up(): void
    {
        DB::statement('ALTER TABLE seasons ALTER COLUMN rental_count TYPE numeric(4,1)');
        DB::statement('ALTER TABLE transactions DROP CONSTRAINT transactions_season_id_check');
        DB::statement("ALTER TABLE transactions ADD CONSTRAINT transactions_season_id_check CHECK (season_id IS NULL OR category IN ('季租繳費', '場地費'))");
    }

    public function down(): void
    {
        DB::statement('ALTER TABLE transactions DROP CONSTRAINT transactions_season_id_check');
        DB::statement("ALTER TABLE transactions ADD CONSTRAINT transactions_season_id_check CHECK (season_id IS NULL OR category = '季租繳費')");
        DB::statement('ALTER TABLE seasons ALTER COLUMN rental_count TYPE integer');
    }
};
