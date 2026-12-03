/**
 * 账号卡片
 * ============================================================================
 * 结构照搬上游 `AccountCard`：
 *
 *   ┌ 头部：状态图标 · 名称/地域 · 状态胶囊/余额 ┐
 *   ├ 流量：大号数字 + 历史按钮 · 进度条 · 百分比/阈值 ┤
 *   └ 底部：最近同步时间 · 设置/刷新/开机/关机         ┘
 *
 * 按钮的执行态由 `busy` 集合驱动：提交后立即禁用并显示 spinner，
 * 直到接口返回，避免连点触发服务端 409。
 */

import { api, humanAmount, relativeTime, type AccountOverview, type InstanceInfo } from '@/api/client'
import { el, iconSvg, iconButton, replaceChildren } from '@/lib/dom'
import { icons, type IconNode } from '@/lib/icons'
import { preloadHistoryChart } from '@/components/HistoryModal'
import { afterAccountChanged, reportError } from '@/lib/actions'
import { toast } from '@/lib/store'

/** 实例状态 → 视觉色调。 */
function statusTone(status: string, enabled: boolean): string {
  if (!enabled) return 'negative'
  if (status === 'running') return 'positive'
  if (status === 'stopped') return 'negative'
  if (!status) return 'neutral'
  return 'warning'
}

/** 实例状态中文名。 */
function statusLabel(status: string): string {
  const map: Record<string, string> = {
    running: '运行中',
    stopped: '已停止',
    starting: '启动中',
    stopping: '停止中',
    pending: '等待中',
  }
  // 空状态表示「还没采集过」，不是「没有实例」——占位实例总会带 ID
  return map[status] ?? '未知'
}

/**
 * 兜底复制：`navigator.clipboard` 只在安全上下文可用，
 * 内网 http 部署时退回临时 textarea + execCommand。
 */
function fallbackCopy(text: string): boolean {
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

/** IPv4 保留前两段；IPv6 保留前两组，其余隐藏。 */
function maskAddress(value: string): string {
  if (value.includes(':')) {
    const [first, second] = value.split(':')
    return `${first || '0'}:${second || '0'}:*`
  }
  return `${value.split('.').slice(0, 2).join('.')}.*.*`
}

const STALE_SNAPSHOT_MS = 15 * 60_000

export interface ThresholdPillSpec {
  text: string
  tone: 'danger' | 'warn'
  tip: string
}

/**
 * 计算熔断状态角标：只有后端确认停机且当前实例确为 `stopped` 时才展示「已熔断停机」，
 * 避免停机待确认或实例仍在运行时误导管理员认为无需跟进。
 */
export function thresholdPillSpec(
  account: Pick<
    AccountOverview,
    'threshold_triggered' | 'over_limit_action' | 'threshold_stop_status' | 'instances'
  >,
): ThresholdPillSpec | null {
  if (!account.threshold_triggered) return null
  if (account.over_limit_action !== 'stop_and_notify') {
    return {
      text: '已达告警阈值',
      tone: 'warn',
      tip: '当前策略为仅通知，实例保持运行',
    }
  }
  const status = account.instances[0]?.status.toLowerCase() ?? ''
  if (account.threshold_stop_status === 'confirmed' && status === 'stopped') {
    return {
      text: '已熔断停机',
      tone: 'danger',
      tip: '本月已达流量阈值且已确认实例停机，自动与手动开机均已锁定',
    }
  }
  if (status === 'stopping') {
    return {
      text: '熔断停机中',
      tone: 'warn',
      tip: '已提交熔断停机指令，等待云端确认停止',
    }
  }
  return {
    text: '熔断待停机',
    tone: 'danger',
    tip: '本月已达流量阈值，停机尚未确认，后续巡检将继续执行停机',
  }
}

/** 判断启用实例的快照是否已超时未更新（超过 3 个巡检周期）。 */
function isSnapshotStale(account: AccountOverview): boolean {
  if (!account.enabled || !account.snapshot_updated_at) return false
  return Date.now() - account.snapshot_updated_at > STALE_SNAPSHOT_MS
}

/**
 * 计算账号数据的渲染指纹。
 *
 * 排除 `snapshot_updated_at`（采集时间戳，不代表可见内容变化）。
 */
function signatureOf(account: AccountOverview): string {
  return JSON.stringify({
    id: account.id,
    name: account.name,
    site: account.site_label,
    region: account.region_name,
    threshold: account.traffic_threshold_gb,
    quota: account.quota_gb,
    overLimitAction: account.over_limit_action,
    stopMode: account.stop_mode,
    spot: account.spot_keep_alive,
    enabled: account.enabled,
    dns: account.dns,
    scheduleMode: account.schedule_mode,
    scheduleStart: account.schedule_start_time,
    scheduleStop: account.schedule_stop_time,
    startCron: account.schedule_start_cron,
    stopCron: account.schedule_stop_cron,
    balance: account.balance_amount,
    currency: account.balance_currency,
    cash: account.balance_cash,
    credit: account.balance_credit,
    used: account.traffic_used_gb,
    percent: account.percentage,
    triggered: account.threshold_triggered,
    thresholdStopStatus: account.threshold_stop_status,
    syncErrors: account.sync_errors,
    trafficCurrent: account.traffic_current,
    instances: account.instances.map((instance) => ({
      id: instance.instance_id,
      status: instance.status,
      keep: instance.keep_alive,
      ip: instance.public_ip,
      ipv6: instance.public_ipv6,
    })),
  })
}

/** 账号卡片。 */
export class AccountCard {
  private root: HTMLElement
  private account: AccountOverview
  private signature = ''
  private addressesVisible = false
  private confirmStopTimer: number | null = null

  /** 正在执行中的操作键：`refresh` / `start` / `stop` / `keepalive`。 */
  private readonly busy = new Set<string>()

  constructor(
    account: AccountOverview,
    private readonly onEdit?: (accountId: number) => void,
    private readonly onHistory?: (account: AccountOverview) => void,
  ) {
    this.account = account
    this.signature = signatureOf(account)
    this.root = this.build()
  }

  get element(): HTMLElement {
    return this.root
  }

  /**
   * 用新数据更新。
   *
   * 只有真正变化时才重建 DOM：静默轮询的数据经常一模一样，
   * 无条件重建会让正在聚焦的按钮丢焦点、重置滚动位置。
   */
  update(account: AccountOverview): void {
    const previousInstance = this.account.instances[0]
    const nextInstance = account.instances[0]
    if (
      previousInstance?.instance_id !== nextInstance?.instance_id
      || previousInstance?.public_ip !== nextInstance?.public_ip
      || previousInstance?.public_ipv6 !== nextInstance?.public_ipv6
    ) {
      this.addressesVisible = false
    }
    const next = signatureOf(account)
    if (next === this.signature) {
      this.account = account
      this.refreshRelativeTime(account)
      return
    }
    const previous = this.root
    this.resetStopConfirm()
    this.account = account
    this.signature = next
    this.root = this.build()
    previous.replaceWith(this.root)
  }

  /** 销毁定时器（卡片移除时调用）。 */
  dispose(): void {
    this.resetStopConfirm()
  }

  /** 刷新「同步于 …」文本（不重建 DOM）。 */
  private refreshRelativeTime(account: AccountOverview): void {
    const node = this.root.querySelector<HTMLElement>('[data-role="updated-at"]')
    if (!node) return
    const hasError = account.sync_errors.length > 0
    const stale = hasError || isSnapshotStale(account)
    node.parentElement?.classList.toggle('stale', stale)
    const timeText = account.snapshot_updated_at
      ? relativeTime(account.snapshot_updated_at)
      : '等待首次同步'
    node.textContent = hasError ? `同步告警 · ${timeText}` : timeText
  }

  // -------------------------------------------------------------------------
  // 渲染
  // -------------------------------------------------------------------------

  private build(): HTMLElement {
    const account = this.account
    return el(
      'article',
      {
        class: `glass-card account-card${account.threshold_triggered ? ' account-card--alert' : ''}`,
      },
      this.buildHeader(),
      this.buildTags(),
      this.buildTrafficBlock(),
      this.buildFooter(),
    )
  }

  /** 头部：状态图标 + 名称/地域 + 状态胶囊 + 余额与额度。 */
  private buildHeader(): HTMLElement {
    const account = this.account
    const primary = account.instances[0]
    const status = primary?.status.toLowerCase() ?? ''
    const tone = statusTone(status, account.enabled)
    const text = account.enabled ? statusLabel(status) : '已停用'

    const billing = el('div', { class: 'account-billing' })

    if (account.balance_amount !== null) {
      const breakdown = this.balanceBreakdown()
      const amountText = humanAmount(account.balance_amount, account.balance_currency)
      billing.append(
        el(
          'div',
          {},
          el('span', { text: '账户余额' }),
          breakdown
            ? el('button', {
                class: 'balance-trigger',
                type: 'button',
                text: amountText,
                'data-tip': breakdown,
                'aria-label': `账户余额 ${amountText}（${breakdown}）`,
                on: {
                  click: () => {
                    if (window.matchMedia('(hover: none)').matches) {
                      toast(`余额明细：${breakdown}`, 'ok', 3000)
                    }
                  },
                },
              })
            : el('b', { text: amountText }),
        ),
      )
    }

    billing.append(
      el(
        'div',
        {},
        el('span', { text: '本月额度' }),
        el('b', { text: `${account.quota_gb.toFixed(0)} GB` }),
      ),
    )

    return el(
      'header',
      { class: 'account-card__header' },
      el('div', { class: `status-icon ${tone}` }, iconSvg(icons.server, 20)),
      el(
        'div',
        { class: 'account-title' },
        el('h3', { text: account.name }),
        el('span', { text: account.region_name }),
        this.buildAddress(),
      ),
      el(
        'div',
        { class: 'account-card__side' },
        el('div', { class: `status-pill ${tone}` }, el('i', {}), el('span', { text })),
        billing,
      ),
    )
  }

  /**
   * 公网地址行（IPv4 / IPv6）。
   *
   * 默认遮盖地址，眼睛按钮切换完整显示；点地址仍复制完整值。
   * 实例停机后阿里云收回公网地址，此时显示「未分配」；
   * 快照还没采过（`snapshot_updated_at` 为空）时是「等待同步」。
   */
  private buildAddress(): HTMLElement {
    const instance = this.account.instances[0]
    const addresses = [
      instance?.public_ip ? { version: 'v4', value: instance.public_ip } : null,
      instance?.public_ipv6 ? { version: 'v6', value: instance.public_ipv6 } : null,
    ].filter((item): item is { version: string; value: string } => item !== null)

    if (addresses.length === 0) {
      const text = this.account.snapshot_updated_at ? '未分配公网地址' : '等待同步'
      return el('span', { class: 'account-address account-address--empty', text })
    }

    const values = addresses.map((address) =>
      el('button', {
        class: 'account-address__value',
        type: 'button',
        'aria-label': address.version === 'v6' ? '复制完整 IPv6 地址' : '复制完整 IPv4 地址',
        'data-tip': '复制完整 IP',
        on: { click: () => void this.copyAddress(address.value) },
      }),
    )
    const toggle = el('button', {
      class: 'account-address__toggle',
      type: 'button',
      on: {
        click: () => {
          this.addressesVisible = !this.addressesVisible
          renderVisibility()
        },
      },
    })
    const renderVisibility = () => {
      values.forEach((node, index) => {
        const value = addresses[index]!.value
        node.textContent = this.addressesVisible ? value : maskAddress(value)
      })
      const label = this.addressesVisible ? '隐藏完整 IP' : '查看完整 IP'
      toggle.setAttribute('aria-label', label)
      toggle.setAttribute('data-tip', label)
      toggle.setAttribute('aria-pressed', String(this.addressesVisible))
      replaceChildren(toggle, iconSvg(this.addressesVisible ? icons.eyeOff : icons.eye, 14))
    }
    renderVisibility()

    return el(
      'span',
      { class: 'account-address' },
      el('span', { class: 'account-address__list' }, ...values),
      toggle,
    )
  }

  /** 复制公网 IP，成功后就地给出提示。 */
  private async copyAddress(ip: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(ip)
      toast('已复制公网 IP', 'ok')
    } catch {
      // 非安全上下文（http）或权限被拒时 clipboard 不可用，退回旧接口
      if (fallbackCopy(ip)) {
        toast('已复制公网 IP', 'ok')
      } else {
        toast('复制失败，请手动选中', 'warn')
      }
    }
  }

  /** 余额分项的悬浮文案。 */
  private balanceBreakdown(): string {
    const account = this.account
    const parts: string[] = []
    if (account.balance_cash !== null) {
      parts.push(`现金 ${humanAmount(account.balance_cash, account.balance_currency)}`)
    }
    if (account.balance_credit !== null && account.balance_credit > 0) {
      parts.push(`信用 ${humanAmount(account.balance_credit, account.balance_currency)}`)
    }
    return parts.join(' · ')
  }

  /** 策略与异常角标行（无启用项时不占位）。 */
  private buildTags(): HTMLElement | null {
    const account = this.account
    const pills: HTMLElement[] = []

    const addPill = (text: string, tone: 'danger' | 'warn' | 'info' | 'neutral', tip?: string, onClick?: () => void) => {
      if (onClick) {
        pills.push(
          el('button', {
            class: `strategy-pill strategy-pill--${tone} strategy-pill--clickable`,
            type: 'button',
            text,
            ...(tip ? { 'data-tip': tip, 'aria-label': `${text}：${tip}` } : {}),
            on: { click: onClick },
          }),
        )
        return
      }
      pills.push(
        el('span', {
          class: `strategy-pill strategy-pill--${tone}`,
          text,
          ...(tip ? { 'data-tip': tip } : {}),
        }),
      )
    }

    const thresholdPill = thresholdPillSpec(account)
    if (thresholdPill) {
      addPill(thresholdPill.text, thresholdPill.tone, thresholdPill.tip)
    }

    if (account.spot_keep_alive) {
      addPill('保活', 'info', '抢占式实例异常停机后自动拉起')
    }

    if (account.dns?.enabled) {
      if (account.dns.last_error) {
        const errText = account.dns.last_error
        addPill('DDNS 异常', 'warn', errText, () => toast(`DDNS 错误：${errText}`, 'warn'))
      } else {
        addPill('负载均衡', 'info', '运行中自动同步至共享域名 A 记录')
      }
    }

    if (account.schedule_mode === 'advanced') {
      const start = account.schedule_start_cron?.trim()
      const stop = account.schedule_stop_cron?.trim()
      if (start && stop) {
        addPill('Cron 启停', 'neutral', `开机 ${start} · 关机 ${stop}`)
      } else if (start) {
        addPill('Cron 开机', 'neutral', `开机 ${start}`)
      } else if (stop) {
        addPill('Cron 关机', 'neutral', `关机 ${stop}`)
      }
    } else {
      const start = account.schedule_start_time?.trim()
      const stop = account.schedule_stop_time?.trim()
      if (start && stop) {
        addPill(`定时 ${start}-${stop}`, 'neutral', `每日 ${start} 开机 · ${stop} 关机`)
      } else if (start) {
        addPill(`定时开 ${start}`, 'neutral', `每日 ${start} 定时开机`)
      } else if (stop) {
        addPill(`定时关 ${stop}`, 'neutral', `每日 ${stop} 定时关机`)
      }
    }

    if (pills.length === 0) return null
    return el('div', { class: 'account-tags' }, ...pills)
  }

  /** 流量区：大号数字 + 进度条 + 百分比与阈值。 */
  private buildTrafficBlock(): HTMLElement {
    const account = this.account
    const percent = account.traffic_current ? account.percentage : 0
    const threshold = account.traffic_threshold_gb
    const quota = account.quota_gb
    const effectiveRatio =
      account.traffic_current && threshold > 0
        ? (account.traffic_used_gb / threshold) * 100
        : percent
    const fill =
      account.threshold_triggered || (threshold > 0 && account.traffic_current && account.traffic_used_gb >= threshold)
        ? 'danger'
        : effectiveRatio >= 80
          ? 'warning'
          : ''
    const hasThresholdTick = threshold > 0 && quota > 0 && threshold < quota
    const thresholdPercent = hasThresholdTick ? Math.min(Math.max((threshold / quota) * 100, 1), 99) : 0

    const historyButton = el(
      'button',
      {
        class: 'mini-icon',
        type: 'button',
        'aria-label': '查看历史流量',
        'data-tip': '历史流量',
        on: {
          click: () => this.onHistory?.(this.account),
          // 悬停即开始下载图表模块，点下去时通常已就绪
          pointerenter: () => preloadHistoryChart(),
          focus: () => preloadHistoryChart(),
        },
      },
      iconSvg(icons.chart, 17),
    )

    return el(
      'div',
      {},
      el(
        'div',
        { class: 'traffic-value' },
        el(
          'div',
          {},
          el('strong', { text: account.traffic_current ? account.traffic_used_gb.toFixed(2) : '—' }),
          el('small', { text: ` / ${account.quota_gb.toFixed(0)} GB` }),
        ),
        historyButton,
      ),
      el(
        'div',
        { class: 'progress-track' },
        el(
          'span',
          { class: 'progress-track__clip' },
          el('i', {
            class: fill,
            style: { width: `${Math.min(Math.max(percent, 0), 100)}%` },
          }),
        ),
        hasThresholdTick
          ? el('span', {
              class: 'progress-threshold',
              'data-tip': `告警阈值 ${threshold} GB`,
              style: { left: `${thresholdPercent.toFixed(2)}%` },
            })
          : null,
      ),
      el(
        'div',
        { class: 'progress-meta' },
        el('span', { text: account.traffic_current ? `${percent.toFixed(2)}% 已使用` : '等待本月流量' }),
        el('span', {
          text:
            account.traffic_threshold_gb > 0
              ? `阈值 ${account.traffic_threshold_gb} GB`
              : '未设阈值',
        }),
      ),
    )
  }

  /** 底部：同步时间 + 操作按钮组。 */
  private buildFooter(): HTMLElement {
    const account = this.account
    const primary = account.instances[0]
    const status = primary?.status.toLowerCase() ?? ''
    // 过渡态保留相应的操作按钮并置灰，直到后续采集确认终态。
    const starting = status === 'starting'
    const stopping = status === 'stopping'
    const running = status === 'running' || stopping
    const stopped = status === 'stopped' || starting
    // 状态未知时仍提供控制入口，后端会先核实云端状态；关机仍受保活开关限制。
    const unknown = !status

    const group = el('div', { class: 'control-group' })

    group.append(
      iconButton({
        label: '实例设置',
        icon: icons.settings,
        onClick: () => this.onEdit?.(this.account.id),
      }),
    )

    if (primary) {
      group.append(
        this.actionButton({
          key: 'refresh',
          label: '刷新实例',
          icon: icons.refresh,
          onClick: () => void this.refreshAccount(),
        }),
      )

      if (stopped || unknown) {
        const lockedByThreshold =
          account.threshold_triggered && account.over_limit_action === 'stop_and_notify'
        group.append(
          this.actionButton({
            key: 'start',
            label: starting
              ? '正在启动…'
              : lockedByThreshold
                ? '本月流量已熔断，调高或关闭阈值后可开机'
                : '开机',
            icon: icons.play,
            tone: 'positive',
            disabled: starting || lockedByThreshold,
            onClick: () => void this.toggleInstance(primary, true),
          }),
        )
      }

      if (running || unknown) {
        const keepAlive = account.spot_keep_alive
        group.append(
          this.actionButton({
            key: 'stop',
            label: stopping ? '正在停止…' : keepAlive ? '保活启用，不能关机' : '关机',
            icon: icons.power,
            tone: 'danger',
            disabled: keepAlive || stopping,
            onClick: () => this.handleStopClick(primary),
          }),
        )
      }
    }

    const hasSyncError = account.sync_errors.length > 0
    const stale = hasSyncError || isSnapshotStale(account)
    const timeText = account.snapshot_updated_at
      ? relativeTime(account.snapshot_updated_at)
      : '等待首次同步'
    const errorSummary = hasSyncError
      ? account.sync_errors.join('；')
      : stale
        ? '距离上次成功同步已超过 15 分钟'
        : ''

    const syncNode = el(
      'span',
      {
        class: stale ? 'stale' : '',
        ...(errorSummary ? { 'data-tip': errorSummary } : {}),
        ...(hasSyncError
          ? {
              style: { cursor: 'pointer' },
              on: { click: () => toast(errorSummary, 'warn') },
            }
          : {}),
      },
      iconSvg(hasSyncError ? icons.alert : icons.calendar, 14),
      el('span', {
        dataset: { role: 'updated-at' },
        text: hasSyncError ? `同步告警 · ${timeText}` : timeText,
      }),
    )

    return el(
      'footer',
      { class: 'account-card__footer' },
      syncNode,
      group,
    )
  }

  // -------------------------------------------------------------------------
  // 按钮
  // -------------------------------------------------------------------------

  private actionButton(options: {
    key: string
    label: string
    icon: IconNode
    onClick: () => void
    tone?: 'positive' | 'danger'
    disabled?: boolean
    mini?: boolean
  }): HTMLButtonElement {
    const button = el('button', {
      class: options.mini ? 'mini-icon' : 'icon-button',
      type: 'button',
      'aria-label': options.label,
      'data-tip': options.label,
      'data-action': options.key,
      'data-disabled': String(Boolean(options.disabled)),
    }) as HTMLButtonElement

    if (!options.mini && options.tone) {
      button.classList.add(`icon-button--${options.tone}`)
    }

    const busy = this.busy.has(options.key)
    button.disabled = Boolean(options.disabled) || busy
    button.append(iconSvg(busy ? icons.spinner : options.icon, options.mini ? 17 : 18, busy ? 'spin' : ''))
    button.addEventListener('click', () => {
      if (button.disabled) return
      options.onClick()
    })
    return button
  }

  /** 设置按钮忙碌态（不重建整张卡片）。 */
  private markBusy(key: string, active: boolean, node?: HTMLButtonElement): void {
    if (active) this.busy.add(key)
    else this.busy.delete(key)

    // 同一个动作可能出现在多个位置（流量区的小按钮 + 底部操作组），逐个同步
    const buttons = node
      ? [node]
      : [...this.root.querySelectorAll<HTMLButtonElement>(`[data-action="${key}"]`)]

    for (const button of buttons) {
      if (active) {
        replaceChildren(button, iconSvg(icons.spinner, button.classList.contains('mini-icon') ? 17 : 18, 'spin'))
        button.disabled = true
      } else {
        button.disabled = button.dataset.disabled === 'true'
        replaceChildren(
          button,
          iconSvg(this.iconOf(key), button.classList.contains('mini-icon') ? 17 : 18),
        )
      }
    }
  }

  /** 忙碌态结束后要还原的图标。 */
  private iconOf(key: string): IconNode {
    const map: Record<string, IconNode> = {
      refresh: icons.refresh,
      start: icons.play,
      stop: icons.power,
    }
    return map[key] ?? icons.refresh
  }

  // -------------------------------------------------------------------------
  // 动作
  // -------------------------------------------------------------------------

  private async refreshAccount(): Promise<void> {
    if (this.busy.has('refresh')) return
    this.markBusy('refresh', true)
    try {
      const job = await api.refreshAccount(this.account.id)
      toast(job.result_msg ?? '实例状态已刷新', job.result_msg?.includes('注意：') ? 'warn' : 'ok')
      await afterAccountChanged()
    } catch (error) {
      reportError(error, '刷新失败')
      await afterAccountChanged()
    } finally {
      this.markBusy('refresh', false)
    }
  }

  private resetStopConfirm(): void {
    if (this.confirmStopTimer !== null) {
      window.clearTimeout(this.confirmStopTimer)
      this.confirmStopTimer = null
    }
    const button = this.root?.querySelector<HTMLButtonElement>('[data-action="stop"]')
    if (!button) return
    button.classList.remove('is-armed')
    button.dataset.tip = '关机'
    button.setAttribute('aria-label', '关机')
  }

  /** 关机防误触二次确认。 */
  private handleStopClick(instance: InstanceInfo): void {
    if (this.busy.has('stop')) return
    if (this.confirmStopTimer !== null) {
      this.resetStopConfirm()
      void this.toggleInstance(instance, false)
      return
    }
    const button = this.root.querySelector<HTMLButtonElement>('[data-action="stop"]')
    if (button) {
      button.classList.add('is-armed')
      button.dataset.tip = '再次点击确认关机'
      button.setAttribute('aria-label', '再次点击确认关机')
    }
    if (window.matchMedia('(hover: none)').matches) {
      toast('再次点击关机按钮以确认停机', 'warn', 2800)
    }
    this.confirmStopTimer = window.setTimeout(() => this.resetStopConfirm(), 3200)
  }

  private async toggleInstance(instance: InstanceInfo, start: boolean): Promise<void> {
    if (this.busy.has(start ? 'start' : 'stop')) return
    this.markBusy(start ? 'start' : 'stop', true)
    try {
      if (start) {
        await api.startInstance(this.account.id, instance.instance_id)
      } else {
        await api.stopInstance(this.account.id, instance.instance_id)
      }
      toast(start ? '已发送开机指令' : '已发送关机指令', 'ok')
      await afterAccountChanged()
    } catch (error) {
      reportError(error, start ? '开机失败' : '关机失败')
    } finally {
      this.markBusy(start ? 'start' : 'stop', false)
    }
  }
}

/** 账号卡片列表容器（负责增量更新）。 */
export class AccountList {
  readonly element: HTMLElement

  private readonly cards = new Map<number, AccountCard>()

  constructor(
    private readonly onEdit?: (accountId: number) => void,
    private readonly onHistory?: (account: AccountOverview) => void,
  ) {
    this.element = el('section', { class: 'account-grid' })
  }

  /** 同步账号列表。 */
  render(accounts: AccountOverview[]): void {
    const seen = new Set<number>()

    for (const account of accounts) {
      seen.add(account.id)
      const existing = this.cards.get(account.id)
      if (existing) {
        existing.update(account)
      } else {
        const card = new AccountCard(account, this.onEdit, this.onHistory)
        this.cards.set(account.id, card)
        this.element.append(card.element)
      }
    }

    for (const [id, card] of [...this.cards]) {
      if (!seen.has(id)) {
        card.dispose()
        card.element.remove()
        this.cards.delete(id)
      }
    }
  }

  get size(): number {
    return this.cards.size
  }
}
