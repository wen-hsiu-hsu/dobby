<?php

namespace Tests\Feature;

use App\Models\Activity;
use App\Models\Guest;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class GuestNamingTest extends TestCase
{
    use CreatesDomainRows, RefreshDatabase;

    public function test_seq_counts_up_per_member_and_per_activity(): void
    {
        $a = $this->member('球友甲');
        $b = $this->member('球友乙');
        $first = $this->activity('2027-01-02');
        $second = $this->activity('2027-01-09');

        $this->assertSame(1, Guest::addFor($first, $a->id)->seq);
        $this->assertSame(2, Guest::addFor($first, $a->id)->seq);
        $this->assertSame(3, Guest::addFor($first, $a->id)->seq);
        $this->assertSame(1, Guest::addFor($first, $b->id)->seq);
        $this->assertSame(1, Guest::addFor($second, $a->id)->seq);
    }

    public function test_removing_any_of_a_members_guests_drops_the_highest_number(): void
    {
        $a = $this->member('球友甲');
        $b = $this->member('球友乙');
        $activity = $this->activity('2027-01-02');
        $firstOfA = Guest::addFor($activity, $a->id);
        Guest::addFor($activity, $a->id);
        Guest::addFor($activity, $b->id);

        $firstOfA->removeOneOfSameMember();

        $this->assertSame(
            [[$a->id, 1], [$b->id, 1]],
            $activity->guests()->orderBy('id')->get()->map(fn (Guest $guest) => [$guest->member_id, $guest->seq])->all(),
        );
        $this->assertSame(2, Guest::addFor($activity, $a->id)->seq);
    }

    // 預期字串照 docs/registration.md「Guest 命名規則」，跟 bot 回覆的一樣。
    public function test_display_names_match_the_bot(): void
    {
        $seasonMember = $this->member('球友甲');
        $visitor = $this->member(null, ['line_user_id' => 'U1', 'line_display_name' => '路人 LINE']);
        $this->season('2027-Q1', $seasonMember);
        $activity = $this->activity('2027-01-02');
        foreach ([$seasonMember, $seasonMember, $visitor, $visitor] as $member) {
            Guest::addFor($activity, $member->id);
        }

        $this->assertSame(
            ['球友甲的朋友', '球友甲的朋友 (2)', '路人 LINE', '路人 LINE (2)'],
            $this->guestNames($activity),
        );
    }

    // ADR 0008：季度看活動日，不看 season_id（這兩場都沒填）。
    public function test_season_membership_follows_the_event_date(): void
    {
        $member = $this->member('球友甲');
        $this->season('2026-Q4', $member);
        $this->season('2027-Q1');
        $lastOfYear = $this->activity('2026-12-26');
        $nextQuarter = $this->activity('2027-01-02');
        Guest::addFor($lastOfYear, $member->id);
        Guest::addFor($nextQuarter, $member->id);

        $this->assertSame(['球友甲的朋友'], $this->guestNames($lastOfYear));
        $this->assertSame(['球友甲'], $this->guestNames($nextQuarter));
    }

    private function guestNames(Activity $activity): array
    {
        $activity = $activity->fresh();

        return $activity->guests()->orderBy('id')->get()->map(fn (Guest $guest) => $guest->displayName($activity))->all();
    }
}
