<?php

namespace Tests\Feature;

use App\Models\User;
use Tests\TestCase;

class AdminLoginTest extends TestCase
{
    public function test_guest_is_sent_to_the_login_page(): void
    {
        $this->get('/admin')->assertRedirect('/admin/login');
        $this->get('/admin/login')->assertOk();
    }

    // APP_ENV is `testing` here, so Filament applies the same access check as in production.
    public function test_a_logged_in_user_can_open_the_panel(): void
    {
        $this->actingAs(User::factory()->make())->get('/admin')->assertOk();
    }
}
