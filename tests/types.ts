import type { DailyReportSettings } from '../web/src/api/client.ts'

export interface DnsRecord {
  id: string
  zoneId: string
  type: string
  name: string
  content: string
  ttl: number
  proxied: boolean
}

export interface FixtureState {
  instanceId: string
  stoppedIds: string[]
  trafficCalls: number
  traffic: number
  trafficFailed: boolean
  balanceFailed: boolean
  instancesFailed: boolean
  stopFailed: boolean
  startFailed: boolean
  notifyFailed: boolean
  notifications: number
  stallTraffic: boolean
  stallBody: boolean
  status: string
  stops: number
  starts: number
  requests: number
  trafficResponses: { status: number; body: string }[]
  trafficAttempts: { nonce: string | null; timestamp: string | null; signature: string | null }[] | null
  spot: boolean
  ipv6: string | null
  hideInstanceIpv6: boolean
  networkCalls: number
  networkFailed: boolean
  stallNetwork: boolean
  networkPages: Record<string, unknown> | null
  balanceCalls: number
  instanceCalls: number
  instanceReleased: boolean
  publicIp: string | null
  turnstileStatus: number
  dnsRecords: DnsRecord[]
  dnsCalls: number
  dnsDeletes: number
  dnsDeleteFailed: boolean
  dnsWriteUnknown: boolean
  dnsToken: string
  dnsDeniedZone: string | null
  controlEvents: string[]
  dnsDeleteDelay: number
  notifyDelay: number
  slowDescribeAttempts: number
  slowStopAttempts: number
  barkFailed: boolean
  lastBark: { url: string; body: { device_key: string; level: string } } | null
  lastTelegram: { path: string; body: string } | null
}

// SQL rows retain the database's snake_case names and nullable columns.
export interface SnapshotRow {
  account_id: number
  balance_amount: number | null
  balance_currency: string | null
  balance_cash: number | null
  balance_credit: number | null
  cdt_domestic_bytes: number
  cdt_overseas_bytes: number
  billing_month: string
  instances_json: string
  threshold_triggered_month: string | null
  threshold_limit_gb: number | null
  threshold_notified_month: string | null
  threshold_stop_status: string | null
  traffic_updated_at: number | null
  balance_updated_at: number | null
  instances_updated_at: number | null
  sync_errors_json: string
  updated_at: number
}

export interface AccountRow {
  access_key_id: string
  cloud_account_id: string | null
  config_version: number
  enabled: number
  encrypted_access_key_secret: string
  last_schedule_start_date: string | null
  last_schedule_stop_date: string | null
  last_schedule_start_at: number | null
  last_schedule_stop_at: number | null
}

export interface DdnsConfig {
  zone_id: string
  name: string
  token_enc: string | null
}

export interface DnsSettings {
  enabled: boolean
  token_enc?: string
  state: {
    record_id: string | null
    published_ip: string | null
    pending_ip: string | null
    zone_id: string
    name: string
    missing_once: boolean
    alert: { id: string; running: boolean } | null
    last_error: string | null
  }
}

export interface StoredReport extends DailyReportSettings {
  last_sent_date: string | null
}
