<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;

#[Fillable(['name', 'account', 'note', 'sort_order'])]
class PaymentMethod extends Model
{
    public $timestamps = false;

    protected static function booted(): void
    {
        // bot 依 sort_order、id 排；新增的接在最後，不然預設 0 會插到最前面
        static::creating(function (self $method): void {
            $method->sort_order ??= static::query()->max('sort_order') + 1;
        });
    }

    protected function casts(): array
    {
        return ['sort_order' => 'integer'];
    }
}
