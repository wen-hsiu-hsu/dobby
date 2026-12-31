<?php

namespace App\Filament\Resources\Seasons\RelationManagers;

use App\Models\Member;
use App\Models\SeasonMember;
use Filament\Actions\CreateAction;
use Filament\Actions\DeleteAction;
use Filament\Forms\Components\Select;
use Filament\Notifications\Notification;
use Filament\Resources\RelationManagers\RelationManager;
use Filament\Schemas\Schema;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Facades\DB;

class SeasonMembersRelationManager extends RelationManager
{
    protected static string $relationship = 'seasonMembers';

    protected static ?string $title = '報名成員';

    public function form(Schema $schema): Schema
    {
        return $schema->components([
            Select::make('member_ids')
                ->label('成員')
                ->helperText('可以一次選好幾位，只列還沒報名這一季的。')
                ->multiple()
                ->options(fn (): array => Member::options(
                    except: $this->getOwnerRecord()->seasonMembers()->pluck('member_id')->all(),
                ))
                ->searchable()
                ->required(),
        ]);
    }

    public function table(Table $table): Table
    {
        return $table
            ->modelLabel('報名成員')
            ->heading(fn (): string => '報名成員（'.$this->getOwnerRecord()->seasonMembers()->count().' 人）')
            ->emptyStateHeading('還沒有人報名')
            ->modifyQueryUsing(fn (Builder $query) => $query->with(['member', 'season']))
            // id 就是加入順序，bot 的名單也照這個排
            ->defaultSort('id')
            ->paginated(false)
            ->recordTitle(fn (SeasonMember $record): string => $record->member->displayName())
            ->columns([
                TextColumn::make('display_name')
                    ->label('名字')
                    ->state(fn (SeasonMember $record): string => $record->member->displayName()),
            ])
            ->headerActions([
                CreateAction::make()
                    ->label('新增報名')
                    ->modalHeading('新增報名')
                    ->createAnother(false)
                    ->using(fn (array $data): SeasonMember => DB::transaction(fn (): SeasonMember => collect($data['member_ids'])
                        ->map(fn ($id) => $this->getOwnerRecord()->seasonMembers()->firstOrCreate(['member_id' => (int) $id]))
                        ->last())),
            ])
            ->recordActions([
                DeleteAction::make()
                    ->label('移除')
                    ->modalHeading(fn (SeasonMember $record): string => "把「{$record->member->displayName()}」移出這一季？")
                    ->modalDescription('只取消這一季的報名，成員和收支紀錄都留著。')
                    ->modalSubmitActionLabel('移除')
                    ->successNotificationTitle('已移除')
                    ->before(function (DeleteAction $action, SeasonMember $record): void {
                        if (! $record->hasUpcomingLeave()) {
                            return;
                        }
                        Notification::make()->danger()
                            ->title('這位在這一季還有請假')
                            ->body('先到那幾場活動銷假，再移除報名。')
                            ->persistent()
                            ->send();
                        $action->cancel();
                    }),
            ]);
    }
}
