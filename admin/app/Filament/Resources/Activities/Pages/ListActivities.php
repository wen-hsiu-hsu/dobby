<?php

namespace App\Filament\Resources\Activities\Pages;

use App\Filament\Resources\Activities\ActivityResource;
use App\Models\Activity;
use App\Models\Season;
use Carbon\CarbonImmutable;
use Filament\Actions\Action;
use Filament\Actions\CreateAction;
use Filament\Forms\Components\CheckboxList;
use Filament\Forms\Components\Select;
use Filament\Infolists\Components\TextEntry;
use Filament\Notifications\Notification;
use Filament\Resources\Pages\ListRecords;
use Filament\Schemas\Components\Tabs\Tab;
use Filament\Schemas\Components\Utilities\Get;
use Filament\Schemas\Components\Utilities\Set;
use Filament\Support\Icons\Heroicon;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Collection;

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
            Action::make('batchCreate')
                ->label('批次新增')
                ->icon(Heroicon::OutlinedSquare3Stack3d)
                ->color('gray')
                ->modalHeading('批次新增一季活動')
                ->modalDescription('這一季每個星期六 20:00–22:00，場地數跟季租設定。已經有活動的日期不會動。')
                ->modalSubmitActionLabel('新增')
                ->schema([
                    Select::make('season_id')
                        ->label('季度')
                        ->options(fn (): array => self::datedSeasons()->pluck('name', 'id')->all())
                        // 已經結束的季度不預選：匯入的舊資料可能有整季沒活動列，預選到會建在過去
                        ->default(fn (): ?int => self::datedSeasons()->first(function (Season $season): bool {
                            $end = $season->quarterStart()->addMonths(3);

                            return $end->isFuture() && ! Activity::query()
                                ->where('date', '>=', $season->quarterStart())->where('date', '<', $end)->exists();
                        })?->id)
                        ->required()
                        ->live()
                        ->afterStateUpdated(fn (Set $set) => $set('paused', [])),
                    CheckboxList::make('paused')
                        ->label('打球暫停的星期六')
                        ->options(fn (Get $get): array => self::saturdayOptions(Season::find($get('season_id'))))
                        ->disableOptionWhen(fn (Get $get, string $value): bool => array_key_exists($value, self::existingTypes(Season::find($get('season_id')))))
                        // 停用的選項也收：勾了之後才被別人建起來的日期，送出時照樣略過，不要整批擋下
                        ->in(fn (Get $get): array => array_keys(self::saturdayOptions(Season::find($get('season_id')))))
                        ->columns(['default' => 2])
                        ->live()
                        ->visible(fn (Get $get): bool => filled($get('season_id'))),
                    TextEntry::make('week_count')
                        ->label('週數')
                        ->hiddenLabel()
                        ->state(fn (Get $get): ?string => self::weekCount(Season::find($get('season_id')), $get('paused') ?? [])['text'])
                        ->color(fn (Get $get): ?string => self::weekCount(Season::find($get('season_id')), $get('paused') ?? [])['matches'] ? null : 'warning')
                        ->visible(fn (Get $get): bool => filled($get('season_id'))),
                ])
                ->action(function (array $data): void {
                    $season = Season::findOrFail($data['season_id']);
                    $paused = $data['paused'] ?? [];
                    $rows = array_map(fn (CarbonImmutable $day): array => [
                        'date' => $day->toDateString(),
                        'start_time' => '20:00',
                        'end_time' => '22:00',
                        'type' => in_array($day->toDateString(), $paused, true) ? '打球暫停' : '打球',
                        'season_id' => $season->id,
                        'courts' => null,
                    ], $season->saturdays());
                    // 日期有 unique：已經有活動的（包括剛好同時被別人建的）直接跳過，不覆蓋
                    $created = Activity::query()->insertOrIgnore($rows);
                    $skipped = count($rows) - $created;

                    Notification::make()->success()->title("新增 {$created} 場、略過 {$skipped} 場")->send();
                }),
            CreateAction::make()->label('新增活動'),
        ];
    }

    /**
     * 名稱對得到季度的季租，新的在前。
     *
     * @return Collection<int, Season>
     */
    private static function datedSeasons(): Collection
    {
        return Season::query()->orderByDesc('name')->get()
            ->filter(fn (Season $season): bool => $season->quarterStart() !== null)
            ->values();
    }

    /**
     * 這一季已經有活動的星期六 => 類型。
     *
     * @return array<string, string>
     */
    private static function existingTypes(?Season $season): array
    {
        $days = array_map(fn (CarbonImmutable $day): string => $day->toDateString(), $season?->saturdays() ?? []);
        if ($days === []) {
            return [];
        }

        return Activity::query()->whereIn('date', $days)->get()
            ->mapWithKeys(fn (Activity $activity): array => [$activity->date->toDateString() => $activity->type])
            ->all();
    }

    /** @return array<string, string> */
    private static function saturdayOptions(?Season $season): array
    {
        $existing = self::existingTypes($season);
        $options = [];
        foreach ($season?->saturdays() ?? [] as $day) {
            $date = $day->toDateString();
            $options[$date] = $day->format('m/d').(isset($existing[$date]) ? "（已有{$existing[$date]}）" : '');
        }

        return $options;
    }

    /**
     * 建完後這一季打球的星期六數（已有的照原本類型算），對照季租設定的租借次數。
     *
     * @param  array<int, string>  $paused
     * @return array{text: ?string, matches: bool}
     */
    private static function weekCount(?Season $season, array $paused): array
    {
        if ($season === null) {
            return ['text' => null, 'matches' => true];
        }
        $existing = self::existingTypes($season);
        $playing = 0;
        foreach ($season->saturdays() as $day) {
            $date = $day->toDateString();
            $type = $existing[$date] ?? (in_array($date, $paused, true) ? '打球暫停' : '打球');
            $playing += $type === '打球' ? 1 : 0;
        }
        $rentals = (float) $season->rental_count;
        $matches = (float) $playing === $rentals;
        $text = "打球 {$playing} 週／季租設定 {$rentals} 次";

        return ['text' => $matches ? $text : "{$text}，對不上，確認一下暫停週（不擋新增）", 'matches' => $matches];
    }
}
