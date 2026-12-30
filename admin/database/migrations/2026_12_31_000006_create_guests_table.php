<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('guests', function (Blueprint $table) {
            $table->id();
            $table->foreignId('activity_id')->constrained()->cascadeOnDelete();
            $table->foreignId('member_id')->constrained();
            $table->integer('seq');
            $table->timestampTz('created_at')->useCurrent();
            $table->unique(['activity_id', 'member_id', 'seq']);
        });
        DB::statement('ALTER TABLE guests ADD CONSTRAINT guests_seq_check CHECK (seq >= 1)');
    }

    public function down(): void
    {
        Schema::dropIfExists('guests');
    }
};
