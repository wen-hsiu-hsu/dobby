<?php

namespace App\Filament\Resources\Announcements;

use App\Filament\Resources\Announcements\Pages\CreateAnnouncement;
use App\Filament\Resources\Announcements\Pages\EditAnnouncement;
use App\Filament\Resources\Announcements\Pages\ListAnnouncements;
use App\Models\Announcement;
use BackedEnum;
use Closure;
use Filament\Forms\Components\MarkdownEditor;
use Filament\Forms\Components\Select;
use Filament\Resources\Resource;
use Filament\Schemas\Components\Utilities\Get;
use Filament\Schemas\Schema;
use Filament\Support\Icons\Heroicon;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;

class AnnouncementResource extends Resource
{
    protected static ?string $model = Announcement::class;

    protected static string|BackedEnum|null $navigationIcon = Heroicon::OutlinedMegaphone;

    protected static ?int $navigationSort = 6;

    protected static ?string $modelLabel = '公告';

    protected static ?string $pluralModelLabel = '公告';

    public static function form(Schema $schema): Schema
    {
        return $schema
            ->columns(1)
            ->components([
                // 只能選 bot 認得、而且還沒有的那幾篇
                Select::make('key')
                    ->label('哪一篇')
                    ->options(fn (): array => self::missingKeys())
                    ->required()
                    ->visibleOn('create'),
                MarkdownEditor::make('body_markdown')
                    ->label('內文')
                    // bot 只認少數幾種語法，其他照字面送到群組（docs/announcements.md）。不放清單按鈕：
                    // 編輯器插的是「* 」，bot 只認「- 」
                    ->toolbarButtons([['heading', 'table'], ['undo', 'redo']])
                    // 標題按鈕多按幾次會變成 ####，bot 只認一到三個 #，其餘照字面送出
                    ->rule(fn (): Closure => function (string $attribute, mixed $value, Closure $fail): void {
                        if (preg_match('/^#{4,}/m', (string) $value)) {
                            $fail('標題最多三個 #，四個以上 bot 會照字面送出。');
                        }
                    })
                    ->helperText('一行就是 LINE 訊息的一行，空行就是空行。只有「# 標題」「- 清單」「--- 分隔線」和表格有特別意思，其他照字面送出。表格只有「新一季公告」的卡片會畫出來。')
                    ->required(fn (Get $get, ?Announcement $record): bool => ! Announcement::mayBeEmpty($record?->key ?? $get('key')))
                    ->dehydrateStateUsing(fn (?string $state): string => $state ?? ''),
            ]);
    }

    public static function table(Table $table): Table
    {
        return $table
            ->stackedOnMobile()
            ->defaultSort('key')
            ->paginated(false)
            ->columns([
                TextColumn::make('title')
                    ->label('篇目')
                    ->state(fn (Announcement $record): string => $record->title())
                    ->description(fn (Announcement $record): string => $record->usage()),
            ]);
    }

    /** @return array<string, string> 還沒有資料的公告 [key => 顯示名] */
    public static function missingKeys(): array
    {
        return array_map(
            fn (array $entry): string => $entry[0],
            array_diff_key(Announcement::KEYS, Announcement::query()->pluck('key', 'key')->all()),
        );
    }

    public static function canCreate(): bool
    {
        return self::missingKeys() !== [];
    }

    // 少一篇指令就回空的，不提供刪除
    public static function canDelete($record): bool
    {
        return false;
    }

    public static function getPages(): array
    {
        return [
            'index' => ListAnnouncements::route('/'),
            'create' => CreateAnnouncement::route('/create'),
            'edit' => EditAnnouncement::route('/{record}/edit'),
        ];
    }
}
