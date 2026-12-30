<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('members', function (Blueprint $table) {
            $table->id();
            $table->text('line_user_id')->nullable()->unique();
            $table->text('name')->nullable()->unique();
            $table->text('line_display_name')->nullable();
            $table->boolean('is_admin')->default(false);
            $table->rawColumn('line_groups', 'text[]')->default(DB::raw("'{}'"));
            $table->rawColumn('line_rooms', 'text[]')->default(DB::raw("'{}'"));
            $table->integer('message_count')->default(0);
            $table->timestampTz('created_at')->useCurrent();
            $table->timestampTz('updated_at')->useCurrent();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('members');
    }
};
