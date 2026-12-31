<?php

namespace App\Filament\Resources\PaymentMethods\Pages;

use App\Filament\Concerns\HaltsOnStaleRecord;
use App\Filament\Resources\PaymentMethods\PaymentMethodResource;
use Filament\Actions\DeleteAction;
use Filament\Resources\Pages\EditRecord;

class EditPaymentMethod extends EditRecord
{
    use HaltsOnStaleRecord;

    protected static string $resource = PaymentMethodResource::class;

    protected static ?string $title = '編輯付款方式';

    protected function guardedColumns(): array
    {
        return ['name', 'account', 'note'];
    }

    protected function getHeaderActions(): array
    {
        return [DeleteAction::make()->modalDescription('付款指令和公告就不會再列出它。')];
    }
}
