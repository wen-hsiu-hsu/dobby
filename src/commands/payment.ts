import * as announcementRepo from '../services/db/announcement-repository.js';
import * as paymentMethodRepo from '../services/db/payment-method-repository.js';
import type { PaymentMethod } from '../services/db/payment-method-repository.js';
import { blocksToText } from '../services/markdown.js';
import { replyMessage } from '../services/line/reply-service.js';
import { logger } from '../utils/logger.js';
import { truncateAltText } from './flex-card-parts.js';
import { fitsBubbleSizeLimit } from './name-list-card.js';
import { buildPaymentBubble, paymentMethodsToText } from './payment-card.js';

export interface Payment {
  methods: PaymentMethod[];
  /** 付款方式列表下方的補充說明（`PAYMENT_V2` 公告），沒有是 ''。 */
  note: string;
}

/** `@Dobby 付款`、`@Dobby 公告` 的 `{PAYMENT_V2}`、`@Dobby season` 的付款區塊共用這份資料。 */
export async function loadPayment(): Promise<Payment> {
  const [methods, noteBlocks] = await Promise.all([
    paymentMethodRepo.findAll(),
    announcementRepo.findByKey('PAYMENT_V2'),
  ]);
  const note = blocksToText(noteBlocks ?? []);
  // 只有空白字元時當成沒有，免得卡片多一段看起來空白的文字
  return { methods, note: note.trim() ? note : '' };
}

/** 純文字版：付款方式一行一種，後面接補充說明。兩者都沒有時是 ''。 */
export function paymentToText({ methods, note }: Payment): string {
  return [paymentMethodsToText(methods), note].filter(Boolean).join('\n');
}

export async function handlePayment(replyToken: string): Promise<void> {
  try {
    const payment = await loadPayment();
    const text = paymentToText(payment);
    if (payment.methods.length === 0) {
      logger.warn('No payment method, replying the note as plain text');
      await replyMessage(replyToken, [{ type: 'text', text: text || '付款資訊為空' }]);
      return;
    }
    const contents = buildPaymentBubble(payment.methods, payment.note);
    if (!fitsBubbleSizeLimit(contents)) {
      logger.warn('Payment card too large for a Flex bubble, falling back to text');
      await replyMessage(replyToken, [{ type: 'text', text }]);
      return;
    }
    await replyMessage(replyToken, [{ type: 'flex', altText: truncateAltText(text), contents }]);
  } catch (err) {
    logger.error({ err }, 'Payment handler error');
    await replyMessage(replyToken, [{ type: 'text', text: '系統錯誤，請稍後再試' }]);
  }
}
