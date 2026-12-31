<?php

namespace App\Filament\Resources\Seasons;

use App\Filament\Resources\Seasons\Pages\CreateSeason;
use App\Filament\Resources\Seasons\Pages\EditSeason;
use App\Filament\Resources\Seasons\Pages\ListSeasons;
use App\Filament\Resources\Seasons\RelationManagers\SeasonMembersRelationManager;
use App\Models\Season;
use BackedEnum;
use Filament\Forms\Components\Select;
use Filament\Forms\Components\Textarea;
use Filament\Forms\Components\TextInput;
use Filament\Resources\Resource;
use Filament\Schemas\Schema;
use Filament\Support\Icons\Heroicon;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

class SeasonResource extends Resource
{
    protected static ?string $model = Season::class;

    protected static string|BackedEnum|null $navigationIcon = Heroicon::OutlinedTicket;

    protected static ?int $navigationSort = 3;

    protected static ?string $modelLabel = '季租';

    protected static ?string $pluralModelLabel = '季租';

    public static function form(Schema $schema): Schema
    {
        return $schema
            ->columns(['default' => 2])
            ->components([
                TextInput::make('name')
                    ->label('季度')
                    ->placeholder('2027-Q1')
                    ->required()
                    ->trim()
                    // bot 和活動用活動日算出這個格式的名稱來找季度。名稱鎖住時不檢查，匯入的舊名稱（2023-Q4-2）才存得了其他欄位
                    ->regex(fn (?Season $record): ?string => $record?->isInUse() ? null : '/^20\d{2}-Q[1-4]$/')
                    ->validationMessages(['regex' => '格式是「20xx 年-Q季」，例如 2027-Q1。'])
                    ->unique()
                    ->disabled(fn (?Season $record): bool => $record?->isInUse() ?? false)
                    ->helperText(fn (?Season $record): ?string => $record?->isInUse() ? '這一季已經有報名、收支或活動，不能改名。' : null)
                    ->columnSpanFull(),
                TextInput::make('location')
                    ->label('地點')
                    ->required()
                    ->trim()
                    ->columnSpanFull(),
                Select::make('default_courts')
                    ->label('場地數')
                    ->options([1 => '1 面', 2 => '2 面', 3 => '3 面'])
                    ->default(2)
                    ->selectablePlaceholder(false)
                    ->required(),
                TextInput::make('rental_count')
                    ->label('租借次數（2 小時）')
                    ->numeric()
                    ->step(0.1)
                    // 欄位是 numeric(4,1)，多打的小數會被資料庫悄悄四捨五入
                    ->rule('decimal:0,1')
                    ->minValue(0)
                    ->maxValue(999)
                    ->required(),
                self::money('court_hourly_price', '每場／小時定價')->required(),
                self::money('guest_fee', '零打費用')->required(),
                self::money('price_per_person', '每人實際收費'),
                // 這兩欄可能是負的；手機的數字鍵盤沒有負號，所以不指定 inputmode
                TextInput::make('refund_per_person')
                    ->label('季打退費')
                    ->helperText('季末才填。')
                    ->integer()
                    ->inputMode(null)
                    ->maxValue(9999999),
                TextInput::make('balance')
                    ->label('結餘')
                    ->integer()
                    ->inputMode(null)
                    ->maxValue(9999999),
                Textarea::make('note')
                    ->label('備註')
                    ->rows(2)
                    ->columnSpanFull(),
            ]);
    }

    public static function table(Table $table): Table
    {
        return $table
            ->stackedOnMobile()
            ->defaultSort('name', 'desc')
            ->modifyQueryUsing(fn (Builder $query) => $query->withCount('seasonMembers'))
            // 對應 Notion 的「收費」視圖
            ->columns([
                TextColumn::make('name')
                    ->label('季度')
                    ->description(fn (Season $record): string => $record->location),
                TextColumn::make('season_members_count')
                    ->label('報名人數')
                    ->formatStateUsing(fn (int $state): string => "{$state} 人"),
                TextColumn::make('default_courts')
                    ->label('場地數')
                    ->formatStateUsing(fn (int $state): string => "{$state} 面"),
                TextColumn::make('total_court_fee')
                    ->label('場租總金額')
                    ->state(fn (Season $record): string => number_format(
                        $record->totalCourtFee(),
                        fmod($record->totalCourtFee(), 1.0) === 0.0 ? 0 : 1,
                    )),
            ]);
    }

    public static function getRelations(): array
    {
        return [SeasonMembersRelationManager::class];
    }

    public static function getPages(): array
    {
        return [
            'index' => ListSeasons::route('/'),
            'create' => CreateSeason::route('/create'),
            'edit' => EditSeason::route('/{record}/edit'),
        ];
    }

    /** 不帶小數、不小於 0 的金額欄。 */
    private static function money(string $name, string $label): TextInput
    {
        return TextInput::make($name)->label($label)->integer()->minValue(0)->maxValue(9999999);
    }
}
