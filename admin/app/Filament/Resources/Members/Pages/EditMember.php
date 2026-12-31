<?php

namespace App\Filament\Resources\Members\Pages;

use App\Filament\Resources\Members\MemberResource;
use App\Models\Member;
use Filament\Actions\Action;
use Filament\Forms\Components\Select;
use Filament\Infolists\Components\TextEntry;
use Filament\Notifications\Notification;
use Filament\Resources\Pages\EditRecord;
use Filament\Schemas\Components\Utilities\Get;
use Filament\Support\Icons\Heroicon;
use Illuminate\Support\Facades\DB;

class EditMember extends EditRecord
{
    protected static string $resource = MemberResource::class;

    protected static ?string $title = '編輯成員';

    /** 開頁時的 updated_at：保存前跟資料庫比，擋住用舊畫面蓋掉別處的改動（例如合併）。 */
    public ?string $loadedUpdatedAt = null;

    public function mount(int|string $record): void
    {
        parent::mount($record);
        $this->loadedUpdatedAt = $this->currentUpdatedAt();
    }

    /** 直接讀資料庫的字串，保留微秒，比 Carbon 轉過的值準。 */
    private function currentUpdatedAt(): ?string
    {
        return DB::table('members')->where('id', $this->record->getKey())->value('updated_at');
    }

    protected function beforeSave(): void
    {
        $current = $this->currentUpdatedAt();
        if ($current !== null && $current === $this->loadedUpdatedAt) {
            return;
        }

        Notification::make()->danger()
            ->title('這位成員剛被改過')
            ->body('可能是合併或在別的畫面改過。重新整理這一頁，再改一次。')
            ->persistent()
            ->send();
        $this->halt();
    }

    protected function afterSave(): void
    {
        $this->loadedUpdatedAt = $this->currentUpdatedAt();
    }

    protected function getHeaderActions(): array
    {
        return [
            Action::make('merge')
                ->label('合併到另一位成員')
                ->icon(Heroicon::OutlinedArrowsPointingIn)
                ->color('danger')
                ->modalHeading(fn (Member $record): string => "合併「{$record->displayName()}」")
                ->modalDescription(fn (Member $record): string => "「{$record->displayName()}」的 LINE 帳號、零打、請假、季租報名和收支會搬到你選的成員，然後刪掉「{$record->displayName()}」。名冊名以你選的成員為準。"
                    .($record->is_admin ? "「{$record->displayName()}」是管理員，合併後你選的成員也會變成管理員。" : '')
                    .'刪掉後無法復原。')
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
