<?php

namespace App\Filament\Resources\Activities\Pages;

use App\Filament\Resources\Activities\ActivityResource;
use Filament\Actions\DeleteAction;
use Filament\Resources\Pages\EditRecord;

class EditActivity extends EditRecord
{
    protected static string $resource = ActivityResource::class;

    protected static ?string $title = '編輯活動';

    protected function getHeaderActions(): array
    {
        return [
            DeleteAction::make()->modalDescription('這場的零打和請假紀錄會一起刪除。'),
        ];
    }
}
