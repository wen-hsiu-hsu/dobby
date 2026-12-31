<?php

namespace App\Filament\Resources\Transactions\Pages;

use App\Filament\Concerns\HaltsOnStaleRecord;
use App\Filament\Resources\Transactions\TransactionResource;
use Filament\Actions\DeleteAction;
use Filament\Resources\Pages\EditRecord;

class EditTransaction extends EditRecord
{
    use HaltsOnStaleRecord;

    protected static string $resource = TransactionResource::class;

    protected static ?string $title = '編輯收支';

    protected function guardedColumns(): array
    {
        return ['occurred_on', 'category', 'income', 'expense', 'member_id', 'payer_text', 'season_id', 'note'];
    }

    protected function getHeaderActions(): array
    {
        return [DeleteAction::make()->modalDescription('刪掉的季租繳費，那個人會回到未繳名單。')];
    }
}
