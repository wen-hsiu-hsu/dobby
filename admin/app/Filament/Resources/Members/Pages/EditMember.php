<?php

namespace App\Filament\Resources\Members\Pages;

use App\Filament\Concerns\HaltsOnStaleRecord;
use App\Filament\Resources\Members\MemberResource;
use App\Models\Member;
use Filament\Actions\Action;
use Filament\Forms\Components\Select;
use Filament\Infolists\Components\TextEntry;
use Filament\Notifications\Notification;
use Filament\Resources\Pages\EditRecord;
use Filament\Schemas\Components\Utilities\Get;
use Filament\Support\Icons\Heroicon;

class EditMember extends EditRecord
{
    use HaltsOnStaleRecord;

    protected static string $resource = MemberResource::class;

    protected static ?string $title = '編輯成員';

    // 不比整列：bot 每則訊息都會改 message_count
    protected function guardedColumns(): array
    {
        return ['name', 'is_admin', 'line_user_id', 'line_display_name'];
    }

    protected function staleTitle(): string
    {
        return '這位成員剛被改過';
    }

    protected function getHeaderActions(): array
    {
        return [
            Action::make('merge')
                ->label('合併到另一位成員')
                ->icon(Heroicon::OutlinedArrowsPointingIn)
                ->color('danger')
                ->modalHeading(fn (Member $record): string => "合併「{$record->displayName()}」")
                ->modalDescription(fn (Member $record): string => "「{$record->displayName()}」的 LINE 帳號、零打、請假、季租報名和收支會搬到你選的成員，然後刪掉「{$record->displayName()}」。名冊名以你選的成員為準。刪掉後無法復原。")
                ->modalSubmitActionLabel('合併')
                ->schema([
                    Select::make('target_id')
                        ->label('併到哪一位')
                        ->options(fn (Member $record): array => Member::options(except: [$record->id]))
                        ->searchable()
                        ->required()
                        ->live(),
                    TextEntry::make('account_warning')
                        ->hiddenLabel()
                        ->color('danger')
                        ->state('兩邊都連結了 LINE 帳號。合併後只留下目前這一位的帳號。')
                        ->visible(fn (Get $get, Member $record): bool => $record->line_user_id !== null
                            && Member::query()->whereKey($get('target_id'))->whereNotNull('line_user_id')->exists()),
                    // 管理員身分取或：只有一邊是管理員時，合併後另一邊的人（或 LINE 帳號）就有管理員權限
                    TextEntry::make('admin_warning')
                        ->hiddenLabel()
                        ->color('danger')
                        ->state('只有一邊是管理員。合併後這位會是管理員。')
                        ->visible(fn (Get $get, Member $record): bool => filled($get('target_id'))
                            && $record->is_admin !== Member::query()->whereKey($get('target_id'))->value('is_admin')),
                ])
                ->action(function (Member $record, array $data): void {
                    $target = Member::findOrFail($data['target_id']);
                    $record->mergeInto($target);

                    Notification::make()->success()->title("已合併到「{$target->refresh()->displayName()}」")->send();
                    // 原本那列已刪：跳轉前還有請求回到這一頁的話，找不到它會閃 404，所以先換成 $target
                    $this->record = $target;
                    $this->redirect(MemberResource::getUrl('edit', ['record' => $target]));
                }),
        ];
    }
}
