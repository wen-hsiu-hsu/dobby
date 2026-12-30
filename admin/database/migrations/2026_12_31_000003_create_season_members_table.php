<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('season_members', function (Blueprint $table) {
            $table->foreignId('season_id')->constrained()->cascadeOnDelete();
            $table->foreignId('member_id')->constrained();
            $table->primary(['season_id', 'member_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('season_members');
    }
};
