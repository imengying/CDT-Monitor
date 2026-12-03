import assert from 'node:assert/strict'
import type { AccountOverview } from '@/api/client'
import { thresholdPillSpec } from '@/components/AccountCard'
import { cronInput } from '@/components/CronEditor'
import { buildTimeline, computeSlotDelta } from '@/components/HistoryModal'

// ---------------------------------------------------------------------------
// 1. 熔断状态角标（AccountCard）
// ---------------------------------------------------------------------------
function makeOverview(
  overrides: Pick<
    AccountOverview,
    'threshold_triggered' | 'over_limit_action' | 'threshold_stop_status'
  > & { instanceStatus?: string },
): Pick<
  AccountOverview,
  'threshold_triggered' | 'over_limit_action' | 'threshold_stop_status' | 'instances'
> {
  return {
    threshold_triggered: overrides.threshold_triggered,
    over_limit_action: overrides.over_limit_action,
    threshold_stop_status: overrides.threshold_stop_status,
    instances:
      overrides.instanceStatus === undefined
        ? []
        : [
            {
              instance_id: 'i-test',
              instance_name: 'ecs-test',
              instance_type: 'ecs.e-c1m1.large',
              region_id: 'cn-hongkong',
              zone_id: 'cn-hongkong-b',
              status: overrides.instanceStatus,
              public_ip: '198.51.100.10',
              public_ipv6: null,
              private_ip: '10.0.0.10',
              instance_charge_type: 'PostPaid',
              spot_strategy: 'SpotAsPriceGo',
              stopped_mode: null,
              os_name: 'Debian',
              creation_time: null,
              expired_time: null,
              spot: true,
              keep_alive: false,
            },
          ],
  }
}

assert.equal(
  thresholdPillSpec(
    makeOverview({
      threshold_triggered: false,
      over_limit_action: 'stop_and_notify',
      threshold_stop_status: null,
      instanceStatus: 'Running',
    }),
  ),
  null,
)

// 实例仍在运行、停机待确认时，严禁显示「已熔断停机」
assert.equal(
  thresholdPillSpec(
    makeOverview({
      threshold_triggered: true,
      over_limit_action: 'stop_and_notify',
      threshold_stop_status: 'pending',
      instanceStatus: 'Running',
    }),
  )?.text,
  '熔断待停机',
)

// 即使后端历史状态曾标为 confirmed，只要实例重新变为 Running，也不能显示「已熔断停机」
assert.equal(
  thresholdPillSpec(
    makeOverview({
      threshold_triggered: true,
      over_limit_action: 'stop_and_notify',
      threshold_stop_status: 'confirmed',
      instanceStatus: 'Running',
    }),
  )?.text,
  '熔断待停机',
)

assert.equal(
  thresholdPillSpec(
    makeOverview({
      threshold_triggered: true,
      over_limit_action: 'stop_and_notify',
      threshold_stop_status: 'pending',
      instanceStatus: 'Stopping',
    }),
  )?.text,
  '熔断停机中',
)

assert.equal(
  thresholdPillSpec(
    makeOverview({
      threshold_triggered: true,
      over_limit_action: 'stop_and_notify',
      threshold_stop_status: 'confirmed',
      instanceStatus: 'Stopped',
    }),
  )?.text,
  '已熔断停机',
)

assert.equal(
  thresholdPillSpec(
    makeOverview({
      threshold_triggered: true,
      over_limit_action: 'notify_only',
      threshold_stop_status: 'notify_only',
      instanceStatus: 'Running',
    }),
  )?.text,
  '已达告警阈值',
)
console.log('✓ AccountCard 熔断角标仅在停机已确认且实例已停止时展示「已熔断停机」')

// ---------------------------------------------------------------------------
// 2. 历史流量增量口径（HistoryModal）
// ---------------------------------------------------------------------------
{
  const d1 = Date.parse('2026-10-10T08:00:00+08:00')
  const d3 = Date.parse('2026-10-12T08:00:00+08:00')
  const d4 = Date.parse('2026-10-13T08:00:00+08:00')
  // 中间 10-11 缺采样：10-12 不能把跨两天增量标成「当日新增」
  const timeline = buildTimeline(
    [
      { recorded_at: d1, traffic_gb: 10, billing_month: '2026-10' },
      { recorded_at: d3, traffic_gb: 16, billing_month: '2026-10' },
      { recorded_at: d4, traffic_gb: 18.5, billing_month: '2026-10' },
    ],
    'daily',
    d4,
  )
  assert.equal(timeline.length, 31)
  assert.equal(timeline[27]?.traffic, 10)
  assert.equal(timeline[28]?.traffic, null)
  assert.equal(timeline[29]?.traffic, 16)
  assert.equal(timeline[30]?.traffic, 18.5)
  assert.equal(computeSlotDelta(timeline, 29), null, '中间缺采样时不能跨空档计算当日新增')
  assert.equal(computeSlotDelta(timeline, 30), 2.5, '紧邻连续日正常计算当日新增')

  // 浏览器使用 UTC，服务端日桶使用北京时间。以采样本身的账期判断增量。
  const localTimezone = process.env.TZ
  process.env.TZ = 'UTC'
  try {
    const oct31 = Date.parse('2026-10-31T00:00:00+08:00')
    const nov01 = Date.parse('2026-11-01T00:00:00+08:00')
    const nov02 = Date.parse('2026-11-02T00:00:00+08:00')
    const crossMonth = buildTimeline(
      [
        { recorded_at: oct31, traffic_gb: 5, billing_month: '2026-10' },
        { recorded_at: nov01, traffic_gb: 8, billing_month: '2026-11' },
        { recorded_at: nov02, traffic_gb: 12, billing_month: '2026-11' },
      ],
      'daily',
      nov02,
    )
    assert.equal(crossMonth[29]?.at, Date.parse('2026-10-31T00:00:00Z'))
    assert.equal(computeSlotDelta(crossMonth, 29), null, '显示日期未跨月但采样跨账期')
    assert.equal(computeSlotDelta(crossMonth, 30), 4, '显示日期跨月但两个点同账期')
  } finally {
    if (localTimezone === undefined) delete process.env.TZ
    else process.env.TZ = localTimezone
  }
}
console.log('✓ HistoryModal 严格仅对紧邻且同账期槽位计算新增流量')

// ---------------------------------------------------------------------------
// 3. Cron 预览在途修改与清空不卡死按钮（CronEditor）
// ---------------------------------------------------------------------------
class FakeElement extends EventTarget {
  readonly tagName: string
  className = ''
  value = ''
  disabled = false
  hidden = false
  checked = false
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  attributes = new Map<string, string>()
  children: (FakeElement | string)[] = []
  private ownText = ''

  constructor(tagName: string) {
    super()
    this.tagName = tagName.toUpperCase()
  }

  get textContent(): string {
    if (this.children.length === 0) return this.ownText
    return this.children
      .map((child) => (typeof child === 'string' ? child : child.textContent))
      .join('')
  }

  set textContent(val: string) {
    this.ownText = String(val)
    this.children = []
  }

  setAttribute(key: string, val: string): void {
    this.attributes.set(key, val)
  }

  append(...nodes: (FakeElement | string)[]): void {
    this.children.push(...nodes)
  }

  replaceChildren(...nodes: (FakeElement | string)[]): void {
    this.ownText = ''
    this.children = [...nodes]
  }

  click(): void {
    if (this.disabled) return
    this.dispatchEvent(new Event('click'))
  }

  findAll(predicate: (node: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = []
    if (predicate(this)) out.push(this)
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        out.push(...child.findAll(predicate))
      }
    }
    return out
  }
}

;(globalThis as unknown as { document: unknown }).document = {
  createElement: (tag: string) => new FakeElement(tag),
}

let pendingResolvers: ((res: Response) => void)[] = []
const originalFetch = globalThis.fetch
globalThis.fetch = (() =>
  new Promise<Response>((resolve) => {
    pendingResolvers.push(resolve)
  })) as unknown as typeof fetch

try {
  // 场景 A：预览请求在途时修改输入框，旧请求返回后按钮不能卡在「预览中…」
  let latestValue = '0 8 * * *'
  const editorA = cronInput({
    label: '定时开机',
    value: latestValue,
    timezone: 'UTC+8',
    onChange: (val) => {
      latestValue = val
    },
  }) as unknown as FakeElement

  const inputA = editorA.findAll((n) => n.tagName === 'INPUT')[0]!
  const buttonsA = editorA.findAll((n) => n.tagName === 'BUTTON')
  const previewBtnA = buttonsA[0]!
  assert.equal(previewBtnA.disabled, true)
  assert.equal(previewBtnA.textContent, '预览中…')

  inputA.value = '0 9 * * *'
  inputA.dispatchEvent(new Event('input'))
  assert.equal(previewBtnA.disabled, false, '修改表达式后立即恢复预览按钮可用')
  assert.equal(previewBtnA.textContent, '预览')

  pendingResolvers.shift()?.(
    Response.json({ valid: true, description: '每天 08:00', occurrences: [1_700_000_000_000] }),
  )
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(previewBtnA.disabled, false, '旧请求返回后按钮仍保持可用')
  assert.equal(previewBtnA.textContent, '预览')

  // 场景 B：预览请求在途时点击「清空」，旧请求返回后按钮不能卡住
  const editorB = cronInput({
    label: '定时关机',
    value: '0 22 * * *',
    timezone: 'UTC+8',
    onChange: (val) => {
      latestValue = val
    },
  }) as unknown as FakeElement
  const buttonsB = editorB.findAll((n) => n.tagName === 'BUTTON')
  const previewBtnB = buttonsB[0]!
  const clearBtnB = buttonsB.find((b) => b.textContent === '清空')!
  assert.equal(previewBtnB.disabled, true)
  assert.equal(previewBtnB.textContent, '预览中…')

  clearBtnB.click()
  assert.equal(latestValue, '')
  assert.equal(previewBtnB.disabled, false, '点击清空后立即恢复预览按钮可用')
  assert.equal(previewBtnB.textContent, '预览')

  pendingResolvers.shift()?.(
    Response.json({ valid: true, description: '每天 22:00', occurrences: [1_700_000_000_000] }),
  )
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(previewBtnB.disabled, false)
  assert.equal(previewBtnB.textContent, '预览')
} finally {
  globalThis.fetch = originalFetch
}
console.log('✓ CronEditor 在途修改或清空表达式后预览按钮不卡死')
