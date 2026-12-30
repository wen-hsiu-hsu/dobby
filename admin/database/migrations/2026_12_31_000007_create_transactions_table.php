<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('transactions', function (Blueprint $table) {
            $table->id();
            $table->date('occurred_on');
            $table->text('category');
            $table->integer('income')->default(0);
            $table->integer('expense')->default(0);
            $table->foreignId('member_id')->nullable()->constrained();
            $table->text('payer_text')->nullable();
            $table->foreignId('season_id')->nullable()->constrained();
            $table->text('note')->nullable();
        });
        DB::statement("ALTER TABLE transactions ADD CONSTRAINT transactions_category_check CHECK (category IN ('雜項', '贊助', '零打', '季租繳費', '設備/耗材', '場地費', '退款'))");
        DB::statement("ALTER TABLE transactions ADD CONSTRAINT transactions_season_id_check CHECK (season_id IS NULL OR category = '季租繳費')");
    }

    public function down(): void
    {
        Schema::dropIfExists('transactions');
    }
};
