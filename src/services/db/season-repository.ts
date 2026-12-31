import type { Season } from '../../types/models.js';
import { withPurpose } from '../../utils/request-context.js';
import { query } from './pool.js';

export function findByName(name: string): Promise<Season | null> {
  return withPurpose('查詢本季場地/費用資料', async () => {
    const [row] = await query<Season>(
      `SELECT s.id, s.name, s.default_courts AS courts, s.guest_fee AS "guestFee", s.location,
         s.rental_count::float8 AS "weekCounts", s.court_hourly_price AS "courtPricePerHour",
         s.price_per_person AS "actualFeePerPerson", s.refund_per_person AS "refundPerPerson", s.balance,
         (s.default_courts * s.rental_count * s.court_hourly_price * 2)::float8 AS "totalPrice",
         COALESCE((
           SELECT json_agg(json_build_object(
             'memberId', m.id,
             'name', COALESCE(m.name, m.line_display_name, ''),
             'lineName', CASE WHEN m.line_user_id IS NOT NULL THEN m.line_display_name END
           ) ORDER BY sm.id)
           FROM season_members sm JOIN members m ON m.id = sm.member_id
           WHERE sm.season_id = s.id
         ), '[]') AS members
       FROM seasons s WHERE s.name = $1`,
      [name],
    );
    return row ?? null;
  });
}
