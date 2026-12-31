<?php

namespace Tests\Feature;

use App\Models\Activity;
use App\Models\Member;
use App\Models\Season;
use Illuminate\Support\Facades\DB;

trait CreatesDomainRows
{
    private function member(?string $name, array $attributes = []): Member
    {
        return Member::create(['name' => $name, ...$attributes])->refresh();
    }

    private function activity(string $date, array $attributes = []): Activity
    {
        return Activity::create(['date' => $date, 'start_time' => '20:00', 'end_time' => '22:00', ...$attributes]);
    }

    private function season(string $name, Member ...$members): Season
    {
        $id = DB::table('seasons')->insertGetId([
            'name' => $name, 'default_courts' => 2, 'guest_fee' => 190,
            'location' => '測試球館', 'rental_count' => 13, 'court_hourly_price' => 400,
        ]);
        $season = Season::findOrFail($id);
        $season->members()->attach(array_map(fn (Member $member) => $member->id, $members));

        return $season;
    }
}
