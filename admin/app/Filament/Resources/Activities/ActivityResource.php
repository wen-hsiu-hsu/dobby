<?php

namespace App\Filament\Resources\Activities;

use App\Filament\Resources\Activities\Pages\CreateActivity;
use App\Filament\Resources\Activities\Pages\EditActivity;
use App\Filament\Resources\Activities\Pages\ListActivities;
use App\Filament\Resources\Activities\RelationManagers\GuestsRelationManager;
use App\Filament\Resources\Activities\RelationManagers\LeavesRelationManager;
use App\Models\Activity;
use App\Models\Season;
use BackedEnum;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Closure;
use Filament\Forms\Components\DatePicker;
use Filament\Forms\Components\Select;
use Filament\Forms\Components\Textarea;
use Filament\Forms\Components\TimePicker;
use Filament\Forms\Components\ToggleButtons;
use Filament\Resources\RelationManagers\RelationGroup;
use Filament\Resources\Resource;
use Filament\Schemas\Components\Utilities\Set;
use Filament\Schemas\Schema;
use Filament\Support\Icons\Heroicon;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

class ActivityResource extends Resource
{
    protected static ?string $model = Activity::class;

    protected static string|BackedEnum|null $navigationIcon = Heroicon::OutlinedCalendarDays;

    protected static ?int $navigationSort = 1;

    protected static ?string $modelLabel = '活動';

    protected static ?string $pluralModelLabel = '活動';

    public static function form(Schema $schema): Schema
    {
        return $schema
            // 手機上也排兩欄，下面的子表才不會被擠到很下面
            ->columns(['default' => 2])
            ->components([
                DatePicker::make('date')
                    ->label('日期')
                    ->required()
                    ->unique()
                    ->rule(self::keepsLeavesValid(...))
                    ->default(fn (): string => Activity::nextFreeSaturday()->toDateString())
                    ->live()
                    ->afterStateUpdated(fn (?string $state, Set $set) => $set('season_id', self::seasonIdFor($state)))
                    ->columnSpanFull(),
                ToggleButtons::make('type')
                    ->label('類型')
                    ->options(Activity::TYPES)
                    ->default('打球')
                    ->inline()
                    ->required()
                    ->columnSpanFull(),
                TimePicker::make('start_time')
                    ->label('開始')
                    ->seconds(false)
                    ->default('20:00')
                    ->required(),
                TimePicker::make('end_time')
                    ->label('結束')
                    ->seconds(false)
                    ->default('22:00')
                    ->required()
                    ->after('start_time'),
                Select::make('courts')
                    ->label('場地數')
                    ->options([1 => '1 面', 2 => '2 面', 3 => '3 面'])
                    ->default(2)
                    ->placeholder('用本季預設'),
                Select::make('season_id')
                    ->label('季度')
                    ->options(fn (): array => Season::query()->orderByDesc('name')->pluck('name', 'id')->all())
                    ->default(fn (): ?int => self::seasonIdFor(Activity::nextFreeSaturday()->toDateString()))
                    ->placeholder('未指定'),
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
            ->defaultSort('date', fn (ListActivities $livewire): string => $livewire->activeTab === 'past' ? 'desc' : 'asc')
            // 欄位合併成三格：手機上每格佔兩行，拆開的話一個畫面看不到兩場
            ->columns([
                TextColumn::make('date')
                    ->label('日期')
                    ->formatStateUsing(fn (CarbonInterface $state): string => $state->locale('zh_TW')->isoFormat('YYYY/MM/DD（dd）'))
                    ->description(fn (Activity $record): string => implode('・', array_filter([
                        substr($record->start_time, 0, 5).'–'.substr($record->end_time, 0, 5),
                        $record->courts === null ? null : "{$record->courts} 面",
                        $record->note,
                    ])))
                    ->wrap(),
                TextColumn::make('type')
                    ->label('類型')
                    ->badge()
                    ->color(fn (string $state): string => $state === '打球暫停' ? 'gray' : 'success'),
                TextColumn::make('attendance')
                    ->label('出席異動')
                    ->state(fn (Activity $record): string => "零打 {$record->guests_count}・請假 {$record->leaves_count}"),
            ])
            ->modifyQueryUsing(fn (Builder $query) => $query->withCount(['guests', 'leaves']));
    }

    public static function getRelations(): array
    {
        // 放在同一個 group：兩張子表上下排，不用切分頁
        return [
            RelationGroup::make('出席', [
                GuestsRelationManager::class,
                LeavesRelationManager::class,
            ]),
        ];
    }

    public static function getPages(): array
    {
        return [
            'index' => ListActivities::route('/'),
            'create' => CreateActivity::route('/create'),
            'edit' => EditActivity::route('/{record}/edit'),
        ];
    }

    /** 改日期換了季度時，原本的請假人可能不是新那一季的季租成員，名額會多算。 */
    private static function keepsLeavesValid(?Activity $record): Closure
    {
        return function (string $attribute, mixed $value, Closure $fail) use ($record): void {
            $date = CarbonImmutable::parse($value);
            if ($record === null || $date->isSameDay($record->date)) {
                return;
            }

            $members = Season::forDate($date)?->members()->pluck('members.id')->all() ?? [];
            if ($record->leaves()->whereNotIn('member_id', $members)->exists()) {
                $fail('這場有請假的人不是新日期那一季的季租成員，先銷假再改日期。');
            }
        };
    }

    private static function seasonIdFor(?string $date): ?int
    {
        return filled($date) ? Season::forDate(CarbonImmutable::parse($date))?->id : null;
    }
}
