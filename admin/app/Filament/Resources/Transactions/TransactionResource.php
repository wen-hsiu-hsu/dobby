<?php

namespace App\Filament\Resources\Transactions;

use App\Filament\Resources\Transactions\Pages\CreateTransaction;
use App\Filament\Resources\Transactions\Pages\EditTransaction;
use App\Filament\Resources\Transactions\Pages\ListTransactions;
use App\Models\Member;
use App\Models\Season;
use App\Models\SeasonMember;
use App\Models\Transaction;
use BackedEnum;
use Filament\Forms\Components\DatePicker;
use Filament\Forms\Components\Select;
use Filament\Forms\Components\Textarea;
use Filament\Forms\Components\TextInput;
use Filament\Resources\Resource;
use Filament\Schemas\Components\Utilities\Get;
use Filament\Schemas\Components\Utilities\Set;
use Filament\Schemas\Schema;
use Filament\Support\Icons\Heroicon;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Filters\SelectFilter;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

class TransactionResource extends Resource
{
    protected static ?string $model = Transaction::class;

    protected static string|BackedEnum|null $navigationIcon = Heroicon::OutlinedBanknotes;

    protected static ?int $navigationSort = 4;

    protected static ?string $modelLabel = '收支';

    protected static ?string $pluralModelLabel = '收支';

    public static function form(Schema $schema): Schema
    {
        return $schema
            ->columns(['default' => 2])
            ->components([
                DatePicker::make('occurred_on')
                    ->label('時間')
                    ->default(fn (): string => today()->toDateString())
                    ->required()
                    ->columnSpanFull(),
                Select::make('category')
                    ->label('項目')
                    ->options(array_combine(Transaction::CATEGORIES, Transaction::CATEGORIES))
                    ->required()
                    ->live()
                    ->afterStateUpdated(self::fillSeasonFee(...))
                    ->columnSpanFull(),
                Select::make('member_id')
                    ->label('付款人')
                    ->options(fn (): array => Member::options())
                    ->searchable()
                    ->placeholder('沒有')
                    ->required(self::needsPayerAndSeason(...))
                    ->live()
                    ->columnSpanFull(),
                TextInput::make('payer_text')
                    ->label('付款明細')
                    ->helperText('付款人不是成員時填這裡。')
                    ->trim()
                    ->columnSpanFull(),
                Select::make('season_id')
                    ->label('季度')
                    ->options(fn (): array => Season::query()->orderByDesc('name')->pluck('name', 'id')->all())
                    ->placeholder('未指定')
                    ->visible(fn (Get $get): bool => in_array($get('category'), Transaction::SEASON_LINKED, true))
                    ->required(self::needsPayerAndSeason(...))
                    ->helperText(fn (Get $get): ?string => self::unpaidHint($get('category'), $get('member_id')))
                    ->live()
                    ->afterStateUpdated(self::fillSeasonFee(...))
                    ->columnSpanFull(),
                // 放在季度下面，自動帶入的金額才會出現在剛選的欄位旁邊。
                // 有付款人和季度的季租繳費會讓那個人離開未繳名單，金額是 0 也一樣，所以至少要 1。
                // 補齊匯入舊資料的付款人或季度時也適用
                TextInput::make('amount')
                    ->label('金額')
                    ->helperText('收入填正數，支出填負數（例如 -500）。')
                    ->placeholder('0')
                    ->integer()
                    // 手機的數字鍵盤沒有負號，所以不指定 inputmode
                    ->inputMode(null)
                    ->required(self::countsAsPaid(...))
                    ->minValue(fn (Get $get): int => self::countsAsPaid($get) ? 1 : -99999999)
                    ->maxValue(99999999)
                    ->dehydrateStateUsing(fn ($state): int => (int) $state)
                    ->columnSpanFull(),
                Textarea::make('note')
                    ->label('備註（付款方式、付款人、時間）')
                    ->rows(2)
                    ->columnSpanFull(),
            ]);
    }

    public static function table(Table $table): Table
    {
        return $table
            ->stackedOnMobile()
            ->defaultSort(fn (Builder $query) => $query->orderByDesc('occurred_on')->orderByDesc('id'))
            ->modifyQueryUsing(fn (Builder $query) => $query->with(['member', 'season']))
            // 併成兩格：手機上每格佔兩行
            ->columns([
                TextColumn::make('payer')
                    ->label('付款 - 人 / 明細')
                    ->state(fn (Transaction $record): string => $record->payerLabel() ?? '（未填）')
                    ->description(fn (Transaction $record): string => implode('・', array_filter([
                        $record->occurred_on->format('Y/m/d'),
                        $record->category,
                        $record->season?->name,
                        $record->note,
                    ])))
                    ->wrap()
                    ->searchable(query: fn (Builder $query, string $search) => $query
                        ->whereHas('member', fn (Builder $member) => $member
                            ->whereLike('name', "%{$search}%")
                            ->orWhereLike('line_display_name', "%{$search}%"))
                        ->orWhereLike('payer_text', "%{$search}%")
                        ->orWhereLike('note', "%{$search}%")),
                TextColumn::make('amount')
                    ->label('金額')
                    ->formatStateUsing(fn (int $state): string => ($state > 0 ? '+' : '').number_format($state))
                    ->color(fn (int $state): string => $state < 0 ? 'danger' : 'success'),
            ])
            ->filters([
                SelectFilter::make('category')
                    ->label('項目')
                    ->options(array_combine(Transaction::CATEGORIES, Transaction::CATEGORIES)),
            ])
            ->paginated([10, 25, 50])
            ->defaultPaginationPageOption(25);
    }

    public static function getPages(): array
    {
        return [
            'index' => ListTransactions::route('/'),
            'create' => CreateTransaction::route('/create'),
            'edit' => EditTransaction::route('/{record}/edit'),
        ];
    }

    /**
     * 季租繳費一定要有付款人和季度，少一個那個人就會一直留在未繳名單。
     * 匯入進來本來就缺的舊資料例外，才改得了它的備註。
     */
    private static function needsPayerAndSeason(Get $get, ?Transaction $record): bool
    {
        $importedIncomplete = $record?->category === Transaction::SEASON_FEE
            && ($record->member_id === null || $record->season_id === null);

        return $get('category') === Transaction::SEASON_FEE && ! $importedIncomplete;
    }

    private static function countsAsPaid(Get $get): bool
    {
        return $get('category') === Transaction::SEASON_FEE && filled($get('member_id')) && filled($get('season_id'));
    }

    /**
     * 新增季租繳費時，選好季度就帶入那一季的每人實際收費（那一季沒設就不動），之後仍可自己改。
     * 編輯時不帶：舊紀錄的實收常跟定價不同（正式資料 62 筆有 17 筆），換季度不能悄悄蓋掉。
     */
    private static function fillSeasonFee(Get $get, Set $set, string $operation): void
    {
        if ($operation !== 'create' || $get('category') !== Transaction::SEASON_FEE) {
            return;
        }

        $price = Season::find($get('season_id'))?->price_per_person;
        if ($price !== null) {
            $set('amount', $price);
        }
    }

    private static function unpaidHint(?string $category, int|string|null $memberId): ?string
    {
        if ($category !== Transaction::SEASON_FEE || blank($memberId)) {
            return null;
        }

        $unpaid = SeasonMember::query()->unpaid()->where('member_id', $memberId)
            ->with('season')->get()->pluck('season.name')->sort()->implode('、');

        return $unpaid === '' ? '這位目前沒有未繳的季度。' : "這位還沒繳：{$unpaid}";
    }
}
