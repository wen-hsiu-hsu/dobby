<?php

namespace Tests\Feature;

use App\Filament\Resources\Announcements\Pages\CreateAnnouncement;
use App\Filament\Resources\Announcements\Pages\EditAnnouncement;
use App\Filament\Resources\Announcements\Pages\ListAnnouncements;
use App\Models\Announcement;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Livewire\Livewire;
use Tests\TestCase;

class AnnouncementPagesTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        $this->actingAs(User::factory()->make());
    }

    public function test_the_list_names_each_announcement_and_where_it_is_used(): void
    {
        Announcement::create(['key' => 'NEWS_TEMPLATE', 'body_markdown' => '公告內文']);
        Announcement::create(['key' => 'INTRODUCE', 'body_markdown' => '我是 Dobby']);

        Livewire::test(ListAnnouncements::class)
            ->assertSee(['公告', '@Dobby 公告', '自我介紹']);
    }

    public function test_the_body_is_saved_exactly_as_typed(): void
    {
        Announcement::create(['key' => 'NEWS_TEMPLATE', 'body_markdown' => '舊的']);
        // bot 一行就是一行訊息：開頭空行、縮排、行尾空白、表格都不能被改掉
        $body = "\n## 時間<br>地點\n  縮排的內容  \n\n---\n- 項目\n\n| 名稱 | 金額 |\n| --- | --- |\n| 場租 | {TOTAL_PRICE} |\n";

        Livewire::test(EditAnnouncement::class, ['record' => 'NEWS_TEMPLATE'])
            ->assertSchemaStateSet(['body_markdown' => '舊的'])
            ->fillForm(['body_markdown' => $body])
            ->call('save')
            ->assertHasNoFormErrors();

        $this->assertSame($body, DB::table('announcements')->where('key', 'NEWS_TEMPLATE')->value('body_markdown'));
    }

    public function test_a_heading_with_more_than_three_hashes_is_refused(): void
    {
        Announcement::create(['key' => 'NEWS_TEMPLATE', 'body_markdown' => '舊的']);

        Livewire::test(EditAnnouncement::class, ['record' => 'NEWS_TEMPLATE'])
            ->fillForm(['body_markdown' => "### 可以\n#### 太多了"])
            ->call('save')
            ->assertHasFormErrors(['body_markdown']);

        $this->assertSame('舊的', DB::table('announcements')->where('key', 'NEWS_TEMPLATE')->value('body_markdown'));
    }

    public function test_only_the_payment_note_may_be_emptied(): void
    {
        Announcement::create(['key' => 'NEWS_TEMPLATE', 'body_markdown' => '公告內文']);
        Announcement::create(['key' => 'PAYMENT_V2', 'body_markdown' => '轉帳後請回報']);

        Livewire::test(EditAnnouncement::class, ['record' => 'NEWS_TEMPLATE'])
            ->fillForm(['body_markdown' => ''])
            ->call('save')
            ->assertHasFormErrors(['body_markdown' => 'required']);
        Livewire::test(EditAnnouncement::class, ['record' => 'PAYMENT_V2'])
            ->fillForm(['body_markdown' => ''])
            ->call('save')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('announcements', ['key' => 'PAYMENT_V2', 'body_markdown' => '']);
        $this->assertDatabaseHas('announcements', ['key' => 'NEWS_TEMPLATE', 'body_markdown' => '公告內文']);
    }

    public function test_a_missing_announcement_can_be_added_but_not_one_that_exists(): void
    {
        Announcement::create(['key' => 'NEWS_TEMPLATE', 'body_markdown' => '公告內文']);

        Livewire::test(CreateAnnouncement::class)
            ->fillForm(['key' => 'NEWS_TEMPLATE', 'body_markdown' => '蓋掉'])
            ->call('create')
            ->assertHasFormErrors(['key']);
        Livewire::test(CreateAnnouncement::class)
            ->fillForm(['key' => 'PAYMENT_V2', 'body_markdown' => '轉帳後請回報'])
            ->call('create')
            ->assertHasNoFormErrors();

        $this->assertDatabaseHas('announcements', ['key' => 'PAYMENT_V2', 'body_markdown' => '轉帳後請回報']);
        $this->assertDatabaseHas('announcements', ['key' => 'NEWS_TEMPLATE', 'body_markdown' => '公告內文']);
    }

    public function test_saving_an_announcement_that_changed_after_the_page_opened_is_refused(): void
    {
        Announcement::create(['key' => 'NEWS_TEMPLATE', 'body_markdown' => '舊的']);
        $stale = Livewire::test(EditAnnouncement::class, ['record' => 'NEWS_TEMPLATE']);
        DB::table('announcements')->where('key', 'NEWS_TEMPLATE')->update(['body_markdown' => '另一位管理員改的']);

        $stale->fillForm(['body_markdown' => '舊畫面改的'])->call('save')->assertNotified('這筆資料剛被改過');

        $this->assertDatabaseHas('announcements', ['body_markdown' => '另一位管理員改的']);
    }
}
