<?php

namespace App\Filament\Resources\Activities\RelationManagers;

use App\Models\Leave;
use App\Models\Member;
use Filament\Actions\CreateAction;
use Filament\Actions\DeleteAction;
use Filament\Forms\Components\Select;
use Filament\Resources\RelationManagers\RelationManager;
use Filament\Schemas\Schema;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

class LeavesRelationManager extends RelationManager
{
    protected static string $relationship = 'leaves';

    protected static ?string $title = '請假';

    public function form(Schema $schema): Schema
    {
        return $schema->components([
            // 只有季租成員能請假（跟 bot 一樣）：非成員請假會讓名額多算一個
            Select::make('member_id')
                ->label('成員')
                ->helperText('只列這一季還沒請假的季租成員。')
                ->options(fn (): array => Member::options(
                    except: $this->getOwnerRecord()->leaves()->pluck('member_id')->all(),
                    only: $this->getOwnerRecord()->seasonMemberIds(),
                ))
                ->searchable()
                ->required(),
        ]);
    }

    public function table(Table $table): Table
    {
        return $table
            ->modelLabel('請假')
            ->heading(fn (): string => '請假（'.$this->getOwnerRecord()->leaves()->count().' 人）')
            ->emptyStateHeading(fn (): string => $this->getOwnerRecord()->isPaused() ? '打球暫停，不能新增請假' : '沒有人請假')
            ->modifyQueryUsing(fn (Builder $query) => $query->with('member'))
            ->defaultSort('id')
            ->paginated(false)
            ->recordTitle(fn (Leave $record): string => $record->member->displayName())
            ->columns([
                TextColumn::make('display_name')
                    ->label('名字')
                    ->state(fn (Leave $record): string => $record->member->displayName()),
            ])
            ->headerActions([
                CreateAction::make()
                    ->label('新增請假')
                    ->modalHeading('新增請假')
                    ->visible(fn (): bool => ! $this->getOwnerRecord()->isPaused()),
            ])
            ->recordActions([
                DeleteAction::make()
                    ->label('銷假')
                    ->modalHeading(fn (Leave $record): string => "幫「{$record->member->displayName()}」銷假？")
                    ->modalDescription('只取消這一場的請假，不會刪掉成員。')
                    ->modalSubmitActionLabel('銷假')
                    ->successNotificationTitle('已銷假'),
            ]);
    }
}
