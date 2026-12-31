<?php

namespace App\Filament\Resources\PaymentMethods\Pages;

use App\Filament\Resources\PaymentMethods\PaymentMethodResource;
use Filament\Resources\Pages\CreateRecord;

class CreatePaymentMethod extends CreateRecord
{
    protected static string $resource = PaymentMethodResource::class;

    protected static ?string $title = '新增付款方式';

    protected function getRedirectUrl(): string
    {
        return $this->getResource()::getUrl('index');
    }
}
