<?php

namespace App\Filament\Concerns;

use Filament\Notifications\Notification;
use Illuminate\Support\Facades\DB;

/**
 * 編輯頁保存前在 transaction 裡鎖住這一列（SELECT … FOR UPDATE），跟開頁時的值比；別處改過就擋下，
 * 免得手機上放著的舊畫面蓋掉別人的改動。只比表單會寫回的欄位。
 */
trait HaltsOnStaleRecord
{
    /** 開頁時的欄位值。 */
    public array $loadedValues = [];

    /** @return array<int, string> 表單會寫回的欄位 */
    abstract protected function guardedColumns(): array;

    public function hasDatabaseTransactions(): bool
    {
        return true;
    }

    public function mount(int|string $record): void
    {
        parent::mount($record);
        $this->loadedValues = $this->currentValues();
    }

    /** @return array<string, mixed> 列不存在（已被刪或併掉）時是空陣列 */
    private function currentValues(bool $lock = false): array
    {
        $row = DB::table($this->record->getTable())
            ->where($this->record->getKeyName(), $this->record->getKey())
            ->when($lock, fn ($query) => $query->lockForUpdate())
            ->first($this->guardedColumns());

        return $row === null ? [] : (array) $row;
    }

    protected function beforeSave(): void
    {
        $current = $this->currentValues(lock: true);
        if ($current !== [] && $current === $this->loadedValues) {
            return;
        }

        Notification::make()->danger()
            ->title($this->staleTitle())
            ->body('可能在別的畫面改過。重新整理這一頁，再改一次。')
            ->persistent()
            ->send();
        $this->halt();
    }

    protected function afterSave(): void
    {
        $this->loadedValues = $this->currentValues();
    }

    protected function staleTitle(): string
    {
        return '這筆資料剛被改過';
    }
}
