<?php

namespace App\Filament\Resources\PaymentMethods;

use App\Filament\Resources\PaymentMethods\Pages\CreatePaymentMethod;
use App\Filament\Resources\PaymentMethods\Pages\EditPaymentMethod;
use App\Filament\Resources\PaymentMethods\Pages\ListPaymentMethods;
use App\Models\PaymentMethod;
use BackedEnum;
use Filament\Forms\Components\TextInput;
use Filament\Resources\Resource;
use Filament\Schemas\Schema;
use Filament\Support\Icons\Heroicon;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

class PaymentMethodResource extends Resource
{
    protected static ?string $model = PaymentMethod::class;

    protected static string|BackedEnum|null $navigationIcon = Heroicon::OutlinedCreditCard;

    protected static ?int $navigationSort = 7;

    protected static ?string $modelLabel = '付款方式';

    protected static ?string $pluralModelLabel = '付款方式';

    public static function form(Schema $schema): Schema
    {
        return $schema
            ->columns(1)
            ->components([
                TextInput::make('name')
                    ->label('名稱')
                    ->required()
                    ->trim(),
                TextInput::make('account')
                    ->label('帳號')
                    ->helperText('有填的話，付款卡上會有「複製」按鈕，複製的就是這串字。')
                    ->trim()
                    ->dehydrateStateUsing(fn (?string $state): ?string => filled($state) ? $state : null),
                TextInput::make('note')
                    ->label('備註')
                    ->trim()
                    ->dehydrateStateUsing(fn (?string $state): ?string => filled($state) ? $state : null),
            ]);
    }

    public static function table(Table $table): Table
    {
        return $table
            ->stackedOnMobile()
            // 跟 bot 的 ORDER BY sort_order, id 一樣
            ->defaultSort(fn (Builder $query) => $query->orderBy('sort_order')->orderBy('id'))
            ->reorderable('sort_order')
            ->paginated(false)
            ->columns([
                TextColumn::make('name')
                    ->label('付款方式')
                    ->description(fn (PaymentMethod $record): string => implode('・', array_filter([
                        $record->account,
                        $record->note,
                    ])))
                    ->wrap(),
            ]);
    }

    public static function getPages(): array
    {
        return [
            'index' => ListPaymentMethods::route('/'),
            'create' => CreatePaymentMethod::route('/create'),
            'edit' => EditPaymentMethod::route('/{record}/edit'),
        ];
    }
}
