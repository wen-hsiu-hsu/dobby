<?php

namespace App\Filament\Pages;

use App\Models\Member;
use App\Models\SeasonMember;
use BackedEnum;
use Filament\Pages\Page;
use Filament\Schemas\Components\EmbeddedTable;
use Filament\Schemas\Schema;
use Filament\Support\Icons\Heroicon;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Concerns\InteractsWithTable;
use Filament\Tables\Contracts\HasTable;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

/** 對應 Notion 首頁的「未繳費名單」視圖。條件在 SeasonMember::unpaid()。 */
class UnpaidMembers extends Page implements HasTable
{
    use InteractsWithTable;

    protected static string|BackedEnum|null $navigationIcon = Heroicon::OutlinedExclamationCircle;

    protected static ?int $navigationSort = 5;

    protected static ?string $title = '未繳名單';

    protected static ?string $slug = 'unpaid';

    public function content(Schema $schema): Schema
    {
        return $schema->components([EmbeddedTable::make()]);
    }

    public function table(Table $table): Table
    {
        return $table
            ->query(fn (): Builder => Member::query()
                ->whereHas('seasonMembers', fn (Builder $query) => $query->unpaid())
                ->with(['seasonMembers' => fn ($query) => $query->unpaid()->with('season')]))
            ->defaultSort(fn (Builder $query) => $query->orderByRaw('COALESCE(name, line_display_name), id'))
            ->heading(fn (): string => '未繳費 '.SeasonMember::query()->unpaid()->distinct()->count('member_id').' 人')
            ->emptyStateHeading('全部繳清')
            ->paginated(false)
            ->columns([
                TextColumn::make('member')
                    ->label('成員')
                    ->state(fn (Member $record): string => $record->displayName())
                    ->description(fn (Member $record): string => '未繳：'.$record->seasonMembers
                        ->pluck('season.name')->sort()->implode('、'))
                    ->wrap(),
            ]);
    }
}
