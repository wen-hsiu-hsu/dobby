<?php

namespace App\Filament\Resources\Activities\RelationManagers;

use App\Models\Guest;
use App\Models\Member;
use Filament\Actions\CreateAction;
use Filament\Actions\DeleteAction;
use Filament\Forms\Components\Select;
use Filament\Resources\RelationManagers\RelationManager;
use Filament\Schemas\Schema;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

class GuestsRelationManager extends RelationManager
{
    protected static string $relationship = 'guests';

    protected static ?string $title = '零打';

    public function form(Schema $schema): Schema
    {
        return $schema->components([
            Select::make('member_id')
                ->label('代報的成員')
                ->options(fn (): array => Member::options())
                ->searchable()
                ->required(),
        ]);
    }

    public function table(Table $table): Table
    {
        return $table
            ->modelLabel('零打')
            ->heading(fn (): string => '零打（'.$this->getOwnerRecord()->guests()->count().' 位）')
            ->emptyStateHeading(fn (): string => $this->getOwnerRecord()->isPaused() ? '打球暫停，不能新增零打' : '還沒有零打')
            ->modifyQueryUsing(fn (Builder $query) => $query->with('member'))
            ->defaultSort('id')
            ->paginated(false)
            ->recordTitle(fn (Guest $record): string => $record->displayName($this->getOwnerRecord()))
            ->columns([
                TextColumn::make('display_name')
                    ->label('名字')
                    ->state(fn (Guest $record): string => $record->displayName($this->getOwnerRecord())),
            ])
            ->headerActions([
                CreateAction::make()
                    ->label('新增零打')
                    ->modalHeading('新增零打')
                    ->visible(fn (): bool => ! $this->getOwnerRecord()->isPaused())
                    ->using(fn (array $data): Guest => Guest::addFor($this->getOwnerRecord(), (int) $data['member_id'])),
            ])
            ->recordActions([
                DeleteAction::make()
                    ->modalDescription('同一個人報了好幾位時，刪掉的是編號最大的那一位。')
                    ->using(function (Guest $record): bool {
                        $record->removeOneOfSameMember();

                        return true;
                    }),
            ]);
    }
}
