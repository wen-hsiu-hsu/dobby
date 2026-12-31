<?php

namespace App\Filament\Resources\Members;

use App\Filament\Resources\Members\Pages\EditMember;
use App\Filament\Resources\Members\Pages\ListMembers;
use App\Models\Member;
use BackedEnum;
use Filament\Forms\Components\TextInput;
use Filament\Forms\Components\Toggle;
use Filament\Infolists\Components\TextEntry;
use Filament\Resources\Resource;
use Filament\Schemas\Schema;
use Filament\Support\Icons\Heroicon;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Filters\TernaryFilter;
use Filament\Tables\Table;

class MemberResource extends Resource
{
    protected static ?string $model = Member::class;

    protected static string|BackedEnum|null $navigationIcon = Heroicon::OutlinedUsers;

    protected static ?int $navigationSort = 2;

    protected static ?string $modelLabel = '成員';

    protected static ?string $pluralModelLabel = '成員';

    public static function form(Schema $schema): Schema
    {
        return $schema
            ->columns(1)
            ->components([
                TextInput::make('name')
                    ->label('名冊名')
                    ->helperText('零打和請假顯示這個名字；空白時顯示 LINE 名稱。')
                    ->trim()
                    ->unique()
                    // 沒有 LINE 名稱可退回時，清掉名冊名就認不出是誰
                    ->required(fn (Member $record): bool => blank($record->line_display_name))
                    ->dehydrateStateUsing(fn (?string $state): ?string => filled($state) ? $state : null),
                TextInput::make('line_display_name')
                    ->label('LINE 名稱')
                    ->disabled(),
                TextEntry::make('line_account')
                    ->label('LINE 帳號')
                    ->state(fn (Member $record): string => $record->line_user_id === null ? '未連結' : '已連結'),
                Toggle::make('is_admin')
                    ->label('管理員')
                    ->helperText('可以幫別人報名、請假，不受名額限制，並使用管理員指令。'),
            ]);
    }

    public static function table(Table $table): Table
    {
        return $table
            ->stackedOnMobile()
            // 新加入的 LINE 帳號排最前面，方便找來合併
            ->defaultSort('id', 'desc')
            // 併成一欄：手機上分四欄的話，一個畫面只看得到兩個人
            ->columns([
                TextColumn::make('name')
                    ->label('成員')
                    ->state(fn (Member $record): string => $record->name ?? '（未登記名冊名）')
                    ->description(fn (Member $record): string => implode('・', array_filter([
                        $record->line_user_id === null ? '未連結 LINE' : 'LINE：'.($record->line_display_name ?? '（沒有名稱）'),
                        $record->is_admin ? '管理員' : null,
                    ])))
                    ->searchable(['name', 'line_display_name']),
            ])
            ->filters([
                TernaryFilter::make('line_user_id')
                    ->label('LINE 帳號')
                    ->nullable()
                    ->trueLabel('已連結')
                    ->falseLabel('未連結'),
            ]);
    }

    // 後台不新增成員：遷移後由 bot 在第一次發言時建立。重複的人用「合併」拿掉。
    public static function canCreate(): bool
    {
        return false;
    }

    public static function getPages(): array
    {
        return [
            'index' => ListMembers::route('/'),
            'edit' => EditMember::route('/{record}/edit'),
        ];
    }
}
