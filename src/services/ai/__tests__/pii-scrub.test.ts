import { describe, it, expect } from 'vitest';
import { scrubPii } from '../pii-scrub.js';

describe('scrubPii', () => {
  it.each([
    ['看這個https://example.com/a?b=1很好笑', '看這個[網址]很好笑'],
    ['報名表 www.example.com 填一下', '報名表 [網址] 填一下'],
    ['加我 lin.ee/AbC123', '加我 [網址]'],
    ['寄到 a.b+c@mail.example.com 給我', '寄到 [Email] 給我'],
    ['a@www.example.com', '[Email]'],
  ])('replaces links and emails: %s', (text, expected) => {
    expect(scrubPii(text)).toBe(expected);
  });

  it.each([
    '0912345678',
    '0912-345-678',
    '0912 345 678',
    '+886912345678',
    '+886 912-345-678',
    '02-2345-6789',
    '04-2222333',
    '037-123456',
    '(02)2345-6789',
    '（02）2345-6789',
  ])('replaces the Taiwan phone number %s', (phone) => {
    expect(scrubPii(`打給我${phone}喔`)).toBe('打給我[電話]喔');
  });

  it.each([
    ['帳號 12345678', '帳號 [數字]'],
    ['帳號012345678901234', '帳號[數字]'],
    ['匯到 １２３４５６７８９', '匯到 [數字]'],
  ])('replaces runs of eight or more digits: %s', (text, expected) => {
    expect(scrubPii(text)).toBe(expected);
  });

  it.each(['@Dobby 你好', '比分 21-15、21-18', '5/9 18:00-20:00', '一人 250 元', '訂單 1234567', '版本 2.5 好用', '12/05 1800-2000', '2026-12-05 1800-2000 打球', '0900-1200 300元', '0930-1130 1400-1600'])(
    'leaves %s alone',
    (text) => {
      expect(scrubPii(text)).toBe(text);
    },
  );
});
