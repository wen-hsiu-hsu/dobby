<?php

namespace Database\Seeders;

use App\Models\Activity;
use App\Models\User;
use Carbon\CarbonImmutable;
use Illuminate\Database\Seeder;

class DatabaseSeeder extends Seeder
{
    public function run(): void
    {
        User::firstOrCreate(['email' => 'admin@example.com'], ['name' => '管理員', 'password' => bcrypt('password')]);

        $names = ['阿明', '小華', '佳玲', '志豪', '雅婷', '俊傑', '怡君', '建宏', '淑芬', '家豪', '美玲', '宗翰'];
        $sat = CarbonImmutable::parse('2026-11-21');
        foreach (range(0, 6) as $i) {
            $day = $sat->addWeeks($i);
            $a = Activity::create([
                'type' => $day->toDateString() === '2026-12-26' ? '暫停' : '打球',
                'date' => $day->toDateString(),
                'start_time' => '20:00',
                'end_time' => '22:00',
                'courts' => $i === 3 ? 3 : 2,
            ]);
            if ($a->type === '打球') {
                foreach (array_slice($names, 0, 4 + $i) as $n) {
                    $a->registrations()->create(['name' => $n]);
                }
            }
        }
    }
}
