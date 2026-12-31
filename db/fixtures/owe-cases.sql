-- 「誰還沒繳季租」的合成案例。後台的未繳名單（admin/tests/Feature/UnpaidMembersTest.php）和 bot 的
-- 欠費查詢（遷移計畫 P5）都要拿這份資料跑，名字要跟 owe-cases.expected.json 一樣。
-- 未繳 = 有任何一季報名了，卻沒有「同一個人、同一季、項目＝季租繳費」的收支。
-- 名單比「有哪些人」，不比順序。名字是名冊名，沒有名冊名的用 LINE 名稱。
-- 給剛建好表的空資料庫用（表名不寫 schema，跟著 search_path）。

INSERT INTO members (name, line_display_name) VALUES
    ('球友甲', NULL),  -- 兩季都報名，只繳了第一季
    ('球友乙', NULL),  -- 兩季都報名、都繳了
    ('球友丙', NULL),  -- 沒報名任何一季（付過零打）
    ('球友丁', NULL),  -- 只報名本季，季租繳費連到上一季
    ('球友戊', NULL),  -- 只報名本季，只有一筆連到本季的場地費
    ('球友己', NULL),  -- 只報名本季，季租繳費沒有連季度
    ('球友庚', NULL),  -- 只報名本季，付款人那欄沒選，只在付款明細寫了名字
    (NULL, '只有暱稱'),  -- 沒有名冊名，只報名本季，沒繳
    ('球友辛', NULL),  -- 只報名本季、繳了；另外那筆退款不影響
    ('球友壬', NULL);  -- 什麼紀錄都沒有

INSERT INTO seasons (name, default_courts, guest_fee, location, rental_count, court_hourly_price) VALUES
    ('2026-Q4', 2, 190, '示範球館', 13, 400),
    ('2027-Q1', 2, 190, '示範球館', 12.5, 400);

INSERT INTO season_members (season_id, member_id)
SELECT s.id, m.id
FROM (VALUES
    ('2026-Q4', '球友甲'), ('2027-Q1', '球友甲'),
    ('2026-Q4', '球友乙'), ('2027-Q1', '球友乙'),
    ('2027-Q1', '球友丁'),
    ('2027-Q1', '球友戊'),
    ('2027-Q1', '球友己'),
    ('2027-Q1', '球友庚'),
    ('2027-Q1', '只有暱稱'),
    ('2027-Q1', '球友辛')
) AS e (season, who)
JOIN seasons s ON s.name = e.season
JOIN members m ON COALESCE(m.name, m.line_display_name) = e.who;

INSERT INTO transactions (occurred_on, category, income, expense, member_id, payer_text, season_id)
SELECT DATE '2027-01-03', t.category, t.income, t.expense, m.id, t.payer_text, s.id
FROM (VALUES
    ('季租繳費', 2600, 0, '球友甲', NULL, '2026-Q4'),
    ('季租繳費', 2600, 0, '球友乙', NULL, '2026-Q4'),
    ('季租繳費', 2600, 0, '球友乙', NULL, '2027-Q1'),
    ('零打', 190, 0, '球友丙', NULL, NULL),
    ('季租繳費', 2600, 0, '球友丁', NULL, '2026-Q4'),
    ('場地費', 0, 10000, '球友戊', NULL, '2027-Q1'),
    ('季租繳費', 2600, 0, '球友己', NULL, NULL),
    ('季租繳費', 2600, 0, NULL, '球友庚', '2027-Q1'),
    ('季租繳費', 2600, 0, '球友辛', NULL, '2027-Q1'),
    ('退款', 0, 190, '球友辛', NULL, NULL)
) AS t (category, income, expense, who, payer_text, season)
LEFT JOIN members m ON COALESCE(m.name, m.line_display_name) = t.who
LEFT JOIN seasons s ON s.name = t.season;
