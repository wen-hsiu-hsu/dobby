<?php

namespace App\Filament\Resources\Announcements\Pages;

use App\Filament\Concerns\HaltsOnStaleRecord;
use App\Filament\Resources\Announcements\AnnouncementResource;
use App\Models\Announcement;
use Filament\Resources\Pages\EditRecord;

class EditAnnouncement extends EditRecord
{
    use HaltsOnStaleRecord;

    protected static string $resource = AnnouncementResource::class;

    public function getTitle(): string
    {
        /** @var Announcement $record */
        $record = $this->getRecord();

        return "編輯{$record->title()}";
    }

    protected function guardedColumns(): array
    {
        return ['body_markdown'];
    }
}
