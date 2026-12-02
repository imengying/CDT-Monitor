-- 旧快照的账月使用面板时区。以最后一次成功的 CDT 采样时间修正标签，
-- 同一份采样的熔断及送达标记一并移到实际账期。
UPDATE account_snapshots
SET billing_month = strftime('%Y-%m', traffic_updated_at / 1000, 'unixepoch', '+8 hours'),
    threshold_triggered_month = CASE WHEN threshold_triggered_month = billing_month
        THEN strftime('%Y-%m', traffic_updated_at / 1000, 'unixepoch', '+8 hours')
        ELSE threshold_triggered_month END,
    threshold_notified_month = CASE WHEN threshold_notified_month = billing_month
        THEN strftime('%Y-%m', traffic_updated_at / 1000, 'unixepoch', '+8 hours')
        ELSE threshold_notified_month END
WHERE traffic_updated_at IS NOT NULL
  AND billing_month <> strftime('%Y-%m', traffic_updated_at / 1000, 'unixepoch', '+8 hours');

-- 若新月低用量已覆盖旧采样，快照标签看起来正确，但旧熔断可能仍在。
-- 用首次触发的日志核实。旧记录无日志时保留现有保护。
UPDATE account_snapshots AS s
SET threshold_triggered_month = NULL, threshold_limit_gb = NULL,
    threshold_stop_status = NULL, threshold_notified_month = NULL
WHERE threshold_triggered_month = billing_month
  AND billing_month <> (
      SELECT strftime('%Y-%m', created_at / 1000, 'unixepoch', '+8 hours')
      FROM action_logs
      WHERE account_id = s.account_id AND action_type = 'threshold_triggered'
      ORDER BY created_at DESC, id DESC LIMIT 1
  );
