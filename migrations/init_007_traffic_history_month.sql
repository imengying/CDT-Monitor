-- 账期取决于实际采样时间。日桶可能跨越北京时间月界，单靠桶起点无法确定账期。
ALTER TABLE traffic_hourly ADD COLUMN billing_month TEXT;
ALTER TABLE traffic_daily ADD COLUMN billing_month TEXT;

UPDATE traffic_hourly
SET billing_month = strftime('%Y-%m', recorded_at / 1000, 'unixepoch', '+8 hours');

-- 存量日桶只在整天属于同一账期时补齐。跨账期的桶保留原用量，账期留空。
UPDATE traffic_daily
SET billing_month = strftime('%Y-%m', recorded_at / 1000, 'unixepoch', '+8 hours')
WHERE strftime('%Y-%m', recorded_at / 1000, 'unixepoch', '+8 hours') =
      strftime('%Y-%m', recorded_at / 1000 + 86399, 'unixepoch', '+8 hours');
