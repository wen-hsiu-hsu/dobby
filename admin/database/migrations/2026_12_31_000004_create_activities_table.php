<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('activities', function (Blueprint $table) {
            $table->id();
            $table->date('date')->unique();
            $table->time('start_time');
            $table->time('end_time');
            $table->text('type')->default('打球');
            $table->foreignId('season_id')->nullable()->constrained();
            $table->smallInteger('courts')->nullable();
            $table->text('note')->nullable();
        });
        DB::statement("ALTER TABLE activities ADD CONSTRAINT activities_type_check CHECK (type IN ('打球', '打球暫停'))");
        DB::statement('ALTER TABLE activities ADD CONSTRAINT activities_courts_check CHECK (courts BETWEEN 1 AND 3)');
        DB::statement('ALTER TABLE activities ADD CONSTRAINT activities_time_check CHECK (end_time > start_time)');
    }

    public function down(): void
    {
        Schema::dropIfExists('activities');
    }
};
