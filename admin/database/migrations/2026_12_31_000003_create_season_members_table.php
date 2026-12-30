<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('season_members', function (Blueprint $table) {
            // id 只用來排序：bot 照加入順序列名單（Notion relation 的順序），匯入時照原順序插入
            $table->id();
            $table->foreignId('season_id')->constrained()->cascadeOnDelete();
            $table->foreignId('member_id')->constrained();
            $table->unique(['season_id', 'member_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('season_members');
    }
};
