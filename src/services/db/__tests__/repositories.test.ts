import { describe, expect, it } from 'vitest';
import { seedAnnouncements, seedPaymentMethods, useTestDatabase } from '../../../test-utils/database.js';
import * as announcementRepo from '../announcement-repository.js';
import * as paymentMethodRepo from '../payment-method-repository.js';
import { query } from '../pool.js';

useTestDatabase();

describe('announcement repository', () => {
  it('returns the parsed body of the requested key, or null when there is no such row', async () => {
    await seedAnnouncements({ INTRODUCE: '## 嗨\n- 我是 Dobby', NEW_SEASON: '另一篇' });

    expect(await announcementRepo.findByKey('INTRODUCE')).toEqual([
      { kind: 'heading', text: '嗨' },
      { kind: 'text', text: '• 我是 Dobby' },
    ]);
    expect(await announcementRepo.findByKey('WELCOME_MESSAGE')).toBeNull();
  });
});

describe('payment method repository', () => {
  it('lists methods by sort_order, with empty strings for missing columns', async () => {
    await seedPaymentMethods(['現金'], ['永豐', '999', '備註']);
    await query('UPDATE payment_methods SET sort_order = 9 WHERE name = $1', ['現金']);

    expect(await paymentMethodRepo.findAll()).toEqual([
      { name: '永豐', account: '999', note: '備註' },
      { name: '現金', account: '', note: '' },
    ]);
  });
});
