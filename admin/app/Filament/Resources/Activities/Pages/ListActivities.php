<?php

namespace App\Filament\Resources\Activities\Pages;

use App\Filament\Resources\Activities\ActivityResource;
use Filament\Actions\CreateAction;
use Filament\Resources\Pages\ListRecords;
use Filament\Schemas\Components\Tabs\Tab;
use Illuminate\Database\Eloquent\Builder;

class ListActivities extends ListRecords
{
    protected static string $resource = ActivityResource::class;

    public function getTabs(): array
    {
        return [
            'upcoming' => Tab::make('今天以後')
                ->modifyQueryUsing(fn (Builder $query) => $query->whereDate('date', '>=', today())),
            'past' => Tab::make('過去')
                ->modifyQueryUsing(fn (Builder $query) => $query->whereDate('date', '<', today())),
        ];
    }

    protected function getHeaderActions(): array
    {
        return [
            CreateAction::make()->label('新增活動'),
        ];
    }
}
