import { withPurpose } from '../../utils/request-context.js';
import { query } from './pool.js';

export interface PaymentMethod {
  name: string;
  account: string;
  note: string;
}

export function findAll(): Promise<PaymentMethod[]> {
  return withPurpose('查詢付款方式', () =>
    query<PaymentMethod>(
      "SELECT name, coalesce(account, '') AS account, coalesce(note, '') AS note FROM payment_methods ORDER BY sort_order, id",
    ),
  );
}
