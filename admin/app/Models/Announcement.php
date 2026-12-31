<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;

#[Fillable(['key', 'body_markdown'])]
class Announcement extends Model
{
    /** bot 認得的公告（src/services/db/announcement-repository.ts）：key => [後台顯示名, 用在哪]。 */
    public const KEYS = [
        'NEWS_TEMPLATE' => ['公告', '@Dobby 公告'],
        'NEW_SEASON' => ['新一季公告', '@Dobby season'],
        'PAYMENT_V2' => ['付款補充說明', '付款方式列表下方'],
        'INTRODUCE' => ['自我介紹', '@Dobby'],
        'WELCOME_MESSAGE' => ['歡迎訊息', '加入群組時'],
    ];

    public $timestamps = false;

    public $incrementing = false;

    protected $primaryKey = 'key';

    protected $keyType = 'string';

    public function title(): string
    {
        return self::KEYS[$this->key][0] ?? $this->key;
    }

    /** 這篇用在哪；不認得的 key bot 不會讀。 */
    public function usage(): string
    {
        return self::KEYS[$this->key][1] ?? 'bot 不讀';
    }

    /** 沒有付款方式的補充說明也行，其他公告清空的話指令會回空的東西。 */
    public static function mayBeEmpty(?string $key): bool
    {
        return $key === 'PAYMENT_V2';
    }
}
