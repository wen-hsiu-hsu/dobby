<?php

namespace App\Filament\Resources\Activities\Schemas;

use App\Models\Activity;
use Carbon\CarbonImmutable;
use Filament\Forms\Components\DatePicker;
use Filament\Forms\Components\Select;
use Filament\Forms\Components\Textarea;
use Filament\Forms\Components\TimePicker;
use Filament\Forms\Components\ToggleButtons;
use Filament\Schemas\Schema;

class ActivityForm
{
    public static function nextFreeSaturday(): string
    {
        $day = CarbonImmutable::tomorrow()->next(CarbonImmutable::SATURDAY)->subWeek();
        if ($day->lt(CarbonImmutable::tomorrow())) {
            $day = $day->addWeek();
        }
        $taken = Activity::where('date', '>=', $day->toDateString())->pluck('date')
            ->map(fn ($d) => $d->toDateString())->flip();
        while ($taken->has($day->toDateString())) {
            $day = $day->addWeek();
        }

        return $day->toDateString();
    }

    public static function configure(Schema $schema): Schema
    {
        return $schema
            ->components([
                ToggleButtons::make('type')->label('類型')
                    ->options(['打球' => '打球', '暫停' => '暫停'])
                    ->default('打球')->inline()->required(),
                DatePicker::make('date')->label('日期')
                    ->default(fn () => self::nextFreeSaturday())
                    ->unique(ignoreRecord: true)->required(),
                TimePicker::make('start_time')->label('開始')
                    ->default('20:00')->seconds(false)->required(),
                TimePicker::make('end_time')->label('結束')
                    ->default('22:00')->seconds(false)->after('start_time')->required(),
                ToggleButtons::make('courts')->label('場地數')
                    ->options([1 => '1 面', 2 => '2 面', 3 => '3 面'])
                    ->default(2)->inline()->required(),
                Textarea::make('note')->label('備註')->columnSpanFull(),
            ]);
    }
}
