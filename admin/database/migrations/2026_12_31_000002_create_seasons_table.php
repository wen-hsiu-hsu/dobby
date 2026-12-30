<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('seasons', function (Blueprint $table) {
            $table->id();
            $table->text('name')->unique();
            $table->smallInteger('default_courts');
            $table->integer('guest_fee');
            $table->text('location');
            $table->integer('rental_count');
            $table->integer('court_hourly_price');
            $table->integer('price_per_person')->nullable();
            $table->integer('refund_per_person')->nullable();
            $table->integer('balance')->nullable();
            $table->text('note')->nullable();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('seasons');
    }
};
