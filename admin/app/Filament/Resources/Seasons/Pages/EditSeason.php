<?php

namespace App\Filament\Resources\Seasons\Pages;

use App\Filament\Concerns\HaltsOnStaleRecord;
use App\Filament\Resources\Seasons\SeasonResource;
use Filament\Resources\Pages\EditRecord;

class EditSeason extends EditRecord
{
    use HaltsOnStaleRecord;

    protected static string $resource = SeasonResource::class;

    protected static ?string $title = '編輯季租';

    protected function guardedColumns(): array
    {
        return ['name', 'location', 'default_courts', 'rental_count', 'court_hourly_price', 'guest_fee',
            'price_per_person', 'refund_per_person', 'balance', 'note'];
    }
}
