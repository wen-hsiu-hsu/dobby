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
            $table->string('type');
            $table->date('date')->unique();
            $table->time('start_time');
            $table->time('end_time');
            $table->smallInteger('courts');
            $table->text('note')->nullable();
            $table->timestamps();
        });
        DB::statement("ALTER TABLE activities ADD CONSTRAINT activities_type_check CHECK (type IN ('打球', '暫停'))");
        DB::statement('ALTER TABLE activities ADD CONSTRAINT activities_courts_check CHECK (courts BETWEEN 1 AND 3)');
        DB::statement('ALTER TABLE activities ADD CONSTRAINT activities_time_check CHECK (end_time > start_time)');

        Schema::create('registrations', function (Blueprint $table) {
            $table->id();
            $table->foreignId('activity_id')->constrained()->cascadeOnDelete();
            $table->string('name');
            $table->timestamp('created_at')->useCurrent();
            $table->unique(['activity_id', 'name']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('registrations');
        Schema::dropIfExists('activities');
    }
};
