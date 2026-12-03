/**
 * 设置弹窗
 * ============================================================================
 * 结构照搬上游 `SettingsPanel`：
 *
 *   modal-layer
 *   ├ modal-scrim
 *   └ settings-panel
 *     ├ header         SYSTEM PREFERENCES / 控制台设置 / 关闭
 *     ├ settings-tabs  横排标签
 *     ├ settings-content 逐页内容（settings-section / form-grid）
 *     └ settings-footer  保存变更
 *
 * 交互约定：
 * * 凭据字段（Secret / Token / Device Key）永不回显，只显示「已配置」，
 *   留空表示不修改；
 * * 表单状态统一放在 `draft` 对象里，渲染时读它、输入时写它，
 *   切换标签页再切回来不会丢用户填了一半的内容。
 */

import {
  api,
  ApiError,
  type AccountDto,
  type ActionLog,
  type AccountInput,
  type BarkUpdate,
  type NotifyChannel,
  type OverLimitAction,
  type PushLevel,
  type SettingsResponse,
  type ScheduleMode,
  type SiteType,
  type StopMode,
  type TelegramUpdate,
  type TurnstileUpdate,
} from '@/api/client'
import {
  el,
  eyebrow,
  field,
  iconButton,
  iconSvg,
  inputShell,
  linkLabelToControl,
  onEscape,
  passwordToggleButton,
  replaceChildren,
  segmented,
  subtleEmpty,
  textInput,
  toggleRow,
  toggleSwitch,
} from '@/lib/dom'
import { SessionDevices } from '@/components/SessionDevices'
import { cronInput } from '@/components/CronEditor'
import { icons, type IconNode } from '@/lib/icons'
import { LOG_FILTERS, logRow, maskInstanceId, type LogFilterKey } from '@/lib/logs'
import { currentMode, setThemeMode, type ThemeMode } from '@/lib/theme'
import { afterSettingsChanged, loadSettings, pushDailyReport, reportError, testNotification } from '@/lib/actions'
import { toast } from '@/lib/store'

type Tab = 'accounts' | 'ddns' | 'turnstile' | 'telegram' | 'bark' | 'report' | 'logs' | 'devices' | 'system'

/**
 * 可选地域。
 *
 * 与上游保持同一份清单和叫法（「华东 1（杭州）」这种官方编号）。
 * 一个账号只对应一个地域，下拉单选即可。
 */
/**
 * 地域下拉项。
 *
 * 与后端 `models::RegionName::of()` 保持同步 —— 那里是「地域 ID → 中文名」
 * 的唯一映射，这里只多承担一个「可选列表」的职责。新增地域时两处都要改。
 */
const REGION_OPTIONS: { value: string; label: string }[] = [
  { value: 'cn-hongkong', label: '中国香港' },
  { value: 'cn-hangzhou', label: '华东 1（杭州）' },
  { value: 'cn-shanghai', label: '华东 2（上海）' },
  { value: 'cn-qingdao', label: '华北 1（青岛）' },
  { value: 'cn-beijing', label: '华北 2（北京）' },
  { value: 'cn-zhangjiakou', label: '华北 3（张家口）' },
  { value: 'cn-huhehaote', label: '华北 5（呼和浩特）' },
  { value: 'cn-wulanchabu', label: '华北 6（乌兰察布）' },
  { value: 'cn-shenzhen', label: '华南 1（深圳）' },
  { value: 'cn-heyuan', label: '华南 2（河源）' },
  { value: 'cn-guangzhou', label: '华南 3（广州）' },
  { value: 'cn-chengdu', label: '西南 1（成都）' },
  { value: 'ap-southeast-1', label: '新加坡' },
  { value: 'ap-northeast-1', label: '日本（东京）' },
  { value: 'ap-northeast-2', label: '韩国（首尔）' },
  { value: 'us-west-1', label: '美国（硅谷）' },
  { value: 'us-east-1', label: '美国（弗吉尼亚）' },
]

/** 账号表单。 */
interface AccountForm {
  id: number | null
  name: string
  siteType: SiteType
  accessKeyId: string
  accessKeySecret: string
  regionId: string
  instanceId: string
  /** 告警阈值（GB）。0 表示不限制也不告警。 */
  trafficThresholdGb: number
  overLimitAction: OverLimitAction
  stopMode: StopMode
  scheduleStart: string
  scheduleStop: string
  /** 定时模式：简单（每日 HH:MM）/ 进阶（五字段 Cron） */
  scheduleMode: ScheduleMode
  scheduleStartCron: string
  scheduleStopCron: string
  dnsEnabled: boolean
  dnsError: string | null
  spotKeepAlive: boolean
  enabled: boolean
}

/** 空账号表单。 */
function blankAccountForm(): AccountForm {
  return {
    id: null,
    name: '',
    siteType: 'china',
    accessKeyId: '',
    accessKeySecret: '',
    regionId: 'cn-hongkong',
    instanceId: '',
    trafficThresholdGb: 0,
    overLimitAction: 'stop_and_notify',
    stopMode: 'StopCharging',
    scheduleStart: '',
    scheduleStop: '',
    scheduleMode: 'simple',
    scheduleStartCron: '',
    scheduleStopCron: '',
    dnsEnabled: false,
    dnsError: null,
    spotKeepAlive: false,
    enabled: true,
  }
}

/** 由 DTO 生成表单（AccessKey 类字段永远留空，留空即保持原值）。 */
function formFromAccount(account: AccountDto): AccountForm {
  return {
    id: account.id,
    name: account.name,
    siteType: account.site_type,
    accessKeyId: '',
    accessKeySecret: '',
    regionId: account.region_id,
    instanceId: account.instance_id,
    trafficThresholdGb: account.traffic_threshold_gb,
    overLimitAction: account.over_limit_action,
    stopMode: account.stop_mode,
    scheduleStart: account.schedule_start_time ?? '',
    scheduleStop: account.schedule_stop_time ?? '',
    scheduleMode: account.schedule_mode === 'advanced' ? 'advanced' : 'simple',
    scheduleStartCron: account.schedule_start_cron ?? '',
    scheduleStopCron: account.schedule_stop_cron ?? '',
    dnsEnabled: account.dns.enabled,
    dnsError: account.dns.last_error,
    spotKeepAlive: account.spot_keep_alive,
    enabled: account.enabled,
  }
}

/** 选项卡定义。 */
const TABS: { key: Tab; label: string; icon: IconNode }[] = [
  { key: 'accounts', label: '实例', icon: icons.server },
  { key: 'ddns', label: 'DDNS', icon: icons.cloud },
  { key: 'turnstile', label: '人机校验', icon: icons.shield },
  { key: 'telegram', label: 'Telegram', icon: icons.send },
  { key: 'bark', label: 'Bark', icon: icons.phone },
  { key: 'report', label: '日报', icon: icons.bell },
  { key: 'logs', label: '日志', icon: icons.activity },
  { key: 'devices', label: '登录设备', icon: icons.devices },
  { key: 'system', label: '系统', icon: icons.settings },
]

/** 设置弹窗。 */
export class SettingsModal {
  readonly element: HTMLDivElement

  private settings: SettingsResponse | null = null
  private activeTab: Tab = 'accounts'
  private openVersion = 0

  private readonly nav = el('nav', { class: 'settings-tabs', 'aria-label': '设置分类' })
  private readonly content: HTMLDivElement
  private readonly footer: HTMLElement
  private readonly tabButtons = new Map<Tab, HTMLButtonElement>()
  private readonly saveButton: HTMLButtonElement
  /** 实例表单的「创建 / 保存修改」，与 saveButton 共用同一个悬浮栏 */
  private readonly formSubmitButton: HTMLButtonElement
  private readonly closeButton: HTMLButtonElement

  private form: AccountForm = blankAccountForm()
  private initialFormSnapshot = JSON.stringify(blankAccountForm())
  private formOpen = false
  private confirmDeleteId: number | null = null
  private savingTab: Tab | null = null
  private testing: NotifyChannel | 'report' | null = null
  private paintTestButton?: () => void
  private previousFocus: HTMLElement | null = null
  private clearLogSearchTimer: (() => void) | null = null

  private ddnsDraft = { zoneId: '', name: '', token: '' }
  private turnstileDraft = { enabled: false, siteKey: '', secretKey: '' }
  private telegramDraft = { enabled: false, chatId: '', token: '' }
  private barkDraft = {
    enabled: false,
    serverUrl: 'https://api.day.app',
    deviceKey: '',
    normalLevel: 'active' as PushLevel,
    alertLevel: 'critical' as PushLevel,
  }
  private reportDraft = { enabled: false, time: '09:00' }
  private timezoneDraft = 'UTC+8'
  private themeDraft: ThemeMode = currentMode()
  private advancedDraft = { logLevel: 'error', jobLockMinutes: 10 }

  private readonly devices = new SessionDevices()

  private removeEscListener: (() => void) | null = null

  constructor() {
    this.content = el('div', { class: 'settings-content' })
    this.saveButton = el('button', {
      class: 'button button--primary',
      type: 'button',
      on: { click: () => this.saveActiveTab() },
    }) as HTMLButtonElement
    this.paintSaving(false)
    this.formSubmitButton = el('button', {
      class: 'button button--primary',
      type: 'button',
      on: { click: () => void this.submitAccount() },
    }) as HTMLButtonElement
    this.footer = el('footer', { class: 'settings-footer' }, this.saveButton)
    this.closeButton = iconButton({ label: '关闭', icon: icons.close, onClick: () => this.requestClose() })

    for (const tab of TABS) {
      const button = el('button', {
        type: 'button',
        on: {
          click: () => {
            if (this.activeTab !== tab.key) this.content.scrollTop = 0
            this.activeTab = tab.key
            this.formOpen = false
            this.confirmDeleteId = null
            this.renderNav()
            this.renderContent()
          },
        },
      }) as HTMLButtonElement
      replaceChildren(button, iconSvg(tab.icon, 17), el('span', { text: tab.label }))
      this.tabButtons.set(tab.key, button)
      this.nav.append(button)
    }

    this.element = el(
      'div',
      { class: 'modal-layer', hidden: true },
      el('div', { class: 'modal-scrim', on: { click: () => this.requestClose() } }),
      el(
        'section',
        {
          class: 'settings-panel',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '系统设置',
        },
        el(
          'header',
          {},
          el('div', {}, eyebrow('SYSTEM PREFERENCES'), el('h2', { text: '控制台设置' })),
          this.closeButton,
        ),
        this.nav,
        this.content,
        this.footer,
      ),
    )
  }

  // -------------------------------------------------------------------------
  // 打开 / 关闭 / 同步
  // -------------------------------------------------------------------------

  /**
   * 打开弹窗。
   *
   * `startWithNewAccount` 打开后直接进入新增账号表单，供空状态的
   * 「添加实例」按钮使用。
   * `editAccountId` 打开后直接进入指定账号的编辑表单，供卡片上的设置按钮使用。
   */
  async open(settings: SettingsResponse | null, startWithNewAccount = false, editAccountId?: number): Promise<void> {
    const version = ++this.openVersion
    if (this.element.hidden) {
      this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    }
    this.element.hidden = false
    document.body.style.overflow = 'hidden'
    this.removeEscListener ??= onEscape(() => this.requestClose())
    this.closeButton.focus({ preventScroll: true })

    if (!settings) {
      this.settings = null
      this.content.inert = false
      this.nav.hidden = true
      this.footer.hidden = true
      this.content.replaceChildren(subtleEmpty('正在读取设置…', icons.spinner))
      settings = await loadSettings()
      if (version !== this.openVersion) return
      if (!settings) {
        this.content.replaceChildren(el('div', { class: 'subtle-empty', role: 'alert' },
          el('span', { text: '读取设置失败' }),
          el('button', {
            class: 'button button--secondary button--small',
            type: 'button',
            text: '重试',
            on: { click: () => void this.open(null, startWithNewAccount, editAccountId) },
          }),
        ))
        return
      }
    }

    this.settings = settings
    this.syncDrafts()
    this.activeTab = 'accounts'
    const target = settings.accounts.find((account) => account.id === editAccountId)
    this.form = target ? formFromAccount(target) : blankAccountForm()
    this.initialFormSnapshot = JSON.stringify(this.form)
    this.formOpen = editAccountId === undefined ? startWithNewAccount : Boolean(target)
    if (editAccountId !== undefined && !target) toast('该实例已不存在', 'warn')
    this.confirmDeleteId = null
    this.nav.hidden = false
    this.renderNav()
    this.renderContent()
  }

  /** 用户主动关闭弹窗（存在未保存草稿时先询问）。 */
  private requestClose(): void {
    if (this.savingTab !== null) return
    if (this.hasUnsavedChanges() && !window.confirm('当前有未保存的更改，确定放弃并关闭吗？')) {
      return
    }
    this.close()
  }

  /** 判断是否存在尚未保存的表单草稿。 */
  private hasUnsavedChanges(): boolean {
    const settings = this.settings
    if (!settings) return false
    if (this.formOpen && JSON.stringify(this.form) !== this.initialFormSnapshot) return true
    if (
      this.ddnsDraft.zoneId !== settings.ddns.zone_id ||
      this.ddnsDraft.name !== settings.ddns.name ||
      this.ddnsDraft.token.trim() !== ''
    ) {
      return true
    }
    if (
      this.turnstileDraft.enabled !== settings.turnstile.enabled ||
      this.turnstileDraft.siteKey.trim() !== '' ||
      this.turnstileDraft.secretKey.trim() !== ''
    ) {
      return true
    }
    if (
      this.telegramDraft.enabled !== settings.telegram.enabled ||
      this.telegramDraft.chatId.trim() !== '' ||
      this.telegramDraft.token.trim() !== ''
    ) {
      return true
    }
    if (
      this.barkDraft.enabled !== settings.bark.enabled ||
      this.barkDraft.serverUrl !== settings.bark.server_url ||
      this.barkDraft.deviceKey.trim() !== '' ||
      this.barkDraft.normalLevel !== settings.bark.normal_level ||
      this.barkDraft.alertLevel !== settings.bark.alert_level
    ) {
      return true
    }
    if (
      this.reportDraft.enabled !== settings.daily_report.enabled ||
      this.reportDraft.time !== settings.daily_report.time
    ) {
      return true
    }
    if (
      this.timezoneDraft !== settings.timezone ||
      this.advancedDraft.logLevel !== settings.advanced.log_level ||
      this.advancedDraft.jobLockMinutes !== Math.round(settings.advanced.job_lock_ttl_ms / 60_000)
    ) {
      return true
    }
    return false
  }

  /** 关闭弹窗。 */
  close(): void {
    const wasOpen = !this.element.hidden
    this.openVersion++
    this.clearLogSearchTimer?.()
    this.clearLogSearchTimer = null
    this.element.hidden = true
    document.body.style.overflow = ''
    this.removeEscListener?.()
    this.removeEscListener = null
    if (wasOpen && this.previousFocus?.isConnected) {
      this.previousFocus.focus({ preventScroll: true })
    }
    this.previousFocus = null
  }

  /**
   * 外部数据刷新（store 里的 settings 变了）。
   *
   * **只更新数据，不重渲染**。弹窗是一个正在编辑的表单：任何 store 变更
   * 都不能冲掉用户已经输入的内容。
   */
  update(settings: SettingsResponse | null): void {
    this.settings = settings
  }

  /** DTO -> 本地草稿。 */
  private syncDrafts(tab?: Tab): void {
    const settings = this.settings
    if (!settings) return

    if (!tab || tab === 'ddns') {
      this.ddnsDraft = {
        zoneId: settings.ddns.zone_id,
        name: settings.ddns.name,
        token: '',
      }
    }
    if (!tab || tab === 'turnstile') {
      this.turnstileDraft = {
        enabled: settings.turnstile.enabled,
        siteKey: '',
        secretKey: '',
      }
    }
    if (!tab || tab === 'telegram') {
      this.telegramDraft = {
        enabled: settings.telegram.enabled,
        chatId: '',
        token: '',
      }
    }
    if (!tab || tab === 'bark') {
      this.barkDraft = {
        enabled: settings.bark.enabled,
        serverUrl: settings.bark.server_url,
        deviceKey: '',
        normalLevel: settings.bark.normal_level,
        alertLevel: settings.bark.alert_level,
      }
    }
    if (!tab || tab === 'report') {
      this.reportDraft = {
        enabled: settings.daily_report.enabled,
        time: settings.daily_report.time,
      }
    }
    if (!tab || tab === 'system') {
      this.timezoneDraft = settings.timezone
      this.advancedDraft = {
        logLevel: settings.advanced.log_level,
        jobLockMinutes: Math.round(settings.advanced.job_lock_ttl_ms / 60_000),
      }
    }
  }

  // -------------------------------------------------------------------------
  // 通用控件
  // -------------------------------------------------------------------------

  /** 单行输入（带外壳）。 */
  private line(
    initial: string,
    onInput: (value: string) => void,
    options: {
      type?: string
      placeholder?: string
      icon?: IconNode
      suffix?: string
      min?: string
      max?: string
      step?: string
      required?: boolean
      /** 有值时默认掩码显示，聚焦后才展示明文，避免截图/录屏泄露。 */
      masked?: boolean
    } = {},
  ): HTMLElement {
    const input = textInput({
      type: options.type ?? 'text',
      value: initial,
      placeholder: options.placeholder,
      autocomplete: options.type === 'password' ? 'new-password' : 'off',
      min: options.min,
      max: options.max,
      step: options.step,
    })
    if (options.required) input.required = true

    // 掩码只影响「没在编辑时」的显示：
    //   未聚焦 → i-bp1…klmn
    //   聚焦   → 真实值，方便查看与修改
    //   失焦   → 再掩回去（用当前值，用户改过也照样掩）
    // 空值时没有可掩的内容，退化成普通输入框。
    let current = initial
    let revealed = false
    const paint = (): void => {
      input.value = revealed || !current ? current : maskInstanceId(current)
    }
    if (options.masked && initial) {
      input.addEventListener('focus', () => {
        revealed = true
        paint()
      })
      input.addEventListener('blur', () => {
        revealed = false
        paint()
      })
      paint()
    }
    input.addEventListener('input', () => {
      current = input.value
      onInput(current)
    })

    const trailing = options.type === 'password' ? passwordToggleButton(input) : null
    return inputShell({ icon: options.icon, input, suffix: options.suffix, trailing })
  }

  /** 时间选择输入（HH:MM）。支持可选清空。 */
  private timeLine(
    initial: string,
    onInput: (value: string) => void,
    options: { clearable?: boolean } = {},
  ): HTMLElement {
    const input = textInput({
      type: 'time',
      value: initial,
      step: '60',
    })
    let clearBtn: HTMLButtonElement | null = null
    if (options.clearable) {
      clearBtn = el(
        'button',
        {
          class: 'input-action',
          type: 'button',
          'aria-label': '清空时间',
          'data-tip': '清空',
          hidden: !initial,
          on: {
            click: () => {
              input.value = ''
              if (clearBtn) clearBtn.hidden = true
              onInput('')
            },
          },
        },
        iconSvg(icons.close, 14),
      ) as HTMLButtonElement
    }
    input.addEventListener('input', () => {
      if (clearBtn) clearBtn.hidden = !input.value
      onInput(input.value)
    })
    return inputShell({ icon: icons.calendar, input, trailing: clearBtn })
  }

  /** 数字输入。 */
  private numberLine(
    initial: number,
    onInput: (value: number) => void,
    options: { min?: string; max?: string; step?: string; suffix?: string } = {},
  ): HTMLElement {
    return this.line(
      String(initial),
      (raw) => {
        const parsed = Number(raw)
        onInput(Number.isFinite(parsed) ? parsed : 0)
      },
      { type: 'number', min: options.min ?? '0.1', max: options.max, step: options.step ?? '1', suffix: options.suffix },
    )
  }

  /** 下拉选择。 */
  private picker<T extends string>(
    initial: T,
    options: { value: T; label: string }[],
    onChange: (value: T) => void,
  ): HTMLElement {
    const node = el('select', { class: 'native-select' }) as HTMLSelectElement
    for (const option of options) {
      node.append(el('option', { value: option.value, text: option.label }))
    }
    node.value = initial
    node.addEventListener('change', () => onChange(node.value as T))
    return node
  }

  /** 地域分组下拉（按 CDT 免费额度池归类展示）。 */
  private regionPicker(initial: string, onChange: (value: string) => void): HTMLElement {
    const node = el('select', { class: 'native-select' }) as HTMLSelectElement
    const overseasGroup = el('optgroup', { label: '中国香港与海外（200 GB 免费池）' })
    const domesticGroup = el('optgroup', { label: '中国内地（20 GB 免费池）' })
    for (const option of REGION_OPTIONS) {
      const isOverseas = option.value === 'cn-hongkong' || !option.value.startsWith('cn-')
      const target = isOverseas ? overseasGroup : domesticGroup
      target.append(el('option', { value: option.value, text: option.label }))
    }
    node.append(overseasGroup, domesticGroup)
    node.value = initial
    node.addEventListener('change', () => onChange(node.value))
    return node
  }

  /** 「已配置」徽章。 */
  private configuredBadge(configured: boolean): HTMLElement | null {
    return configured ? el('span', { class: 'badge badge-ok', text: '已配置' }) : null
  }

  /** 带徽章的字段标签。 */
  private labeledField(label: string, control: HTMLElement, badge?: HTMLElement | null): HTMLElement {
    const labelNode = el('label', {})
    labelNode.append(el('span', { text: label }))
    if (badge) labelNode.append(badge)
    const wrapper = el('div', { class: 'field' }, labelNode, control)
    linkLabelToControl(labelNode, wrapper)
    return wrapper
  }

  /** 异步按钮（测试发送 / 推送日报）。 */
  private asyncButton(
    label: string,
    icon: IconNode,
    key: NotifyChannel | 'report',
    action: () => Promise<void>,
  ): HTMLButtonElement {
    const button = el('button', {
      class: 'button button--secondary',
      type: 'button',
    }) as HTMLButtonElement

    const paint = (): void => {
      const busy = this.testing === key
      button.disabled = this.testing !== null
      replaceChildren(
        button,
        iconSvg(busy ? icons.spinner : icon, 18, busy ? 'spin' : ''),
        el('span', { text: label }),
      )
    }

    this.paintTestButton = paint
    paint()
    button.addEventListener('click', async () => {
      if (this.testing !== null) return
      this.testing = key
      paint()
      try {
        await action()
      } finally {
        this.testing = null
        this.paintTestButton?.()
      }
    })
    return button
  }

  // -------------------------------------------------------------------------
  // 导航与内容分发
  // -------------------------------------------------------------------------

  private renderNav(): void {
    for (const [key, button] of this.tabButtons) {
      button.classList.toggle('active', key === this.activeTab)
      if (key === this.activeTab) {
        button.setAttribute('aria-current', 'page')
        button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      } else {
        button.removeAttribute('aria-current')
      }
    }
    this.paintFooter()
  }

  /**
   * 底部悬浮栏。
   *
   * 实例页在编辑表单打开时显示「创建实例 / 保存修改」，
   * 其余有配置项的标签页用「保存更改」；日志和登录设备只有即时操作，不显示浮动栏。
   */
  private paintFooter(): void {
    this.content.inert = this.savingTab === this.activeTab
    if (this.nav.hidden || this.activeTab === 'logs' || this.activeTab === 'devices') {
      this.footer.hidden = true
      return
    }

    // 实例页只有表单打开时才需要保存动作，列表状态无需底栏
    const wantsForm = this.activeTab === 'accounts' && this.formOpen
    this.footer.hidden = this.activeTab === 'accounts' && !this.formOpen

    if (wantsForm) {
      const busy = this.savingTab !== null
      this.formSubmitButton.disabled = busy
      this.formSubmitButton.textContent = busy
        ? '保存中…'
        : this.form.id === null
          ? '创建实例'
          : '保存修改'
      this.footer.replaceChildren(this.formSubmitButton)
      return
    }

    this.paintSaving(this.savingTab !== null)
    this.footer.replaceChildren(this.saveButton)
  }

  private renderContent(): void {
    this.clearLogSearchTimer?.()
    this.clearLogSearchTimer = null
    this.paintTestButton = undefined
    switch (this.activeTab) {
      case 'accounts':
        this.renderAccounts()
        break
      case 'ddns':
        this.renderDdns()
        break
      case 'turnstile':
        this.renderTurnstile()
        break
      case 'telegram':
        this.renderTelegram()
        break
      case 'bark':
        this.renderBark()
        break
      case 'report':
        this.renderReport()
        break
      case 'logs':
        this.renderLogs()
        break
      case 'devices':
        this.content.replaceChildren(this.devices.element)
        this.devices.refresh()
        break
      case 'system':
        this.renderSystem()
        break
    }
    // 表单开合会改变底栏内容（保存修改 / 创建实例 / 无），统一在这里刷新
    this.paintFooter()
  }

  private saveActiveTab(): void {
    switch (this.activeTab) {
      case 'ddns':
        void this.saveDdns()
        break
      case 'turnstile':
        void this.saveTurnstile()
        break
      case 'telegram':
        void this.saveTelegram()
        break
      case 'bark':
        void this.saveBark()
        break
      case 'report':
        void this.saveReport()
        break
      case 'system':
        void this.saveSystem()
        break
      case 'accounts':
      case 'logs':
      case 'devices':
        break
    }
  }

  // -------------------------------------------------------------------------
  // 实例
  // -------------------------------------------------------------------------

  private renderAccounts(): void {
    const accounts = this.settings?.accounts ?? []

    const addButton = el(
      'button',
      {
        class: 'button button--secondary button--small',
        type: 'button',
        on: {
          click: () => {
            this.form = blankAccountForm()
            this.initialFormSnapshot = JSON.stringify(this.form)
            this.formOpen = true
            this.renderContent()
          },
        },
      },
      iconSvg(icons.plus, 18),
      el('span', { text: '添加实例' }),
    )

    const body = this.formOpen ? this.buildAccountForm() : this.buildAccountList(accounts)
    replaceChildren(this.content, el('div', { class: 'settings-section account-settings' }, addButton, body))
  }

  private buildAccountList(accounts: AccountDto[]): HTMLElement {
    if (accounts.length === 0) {
      return subtleEmpty('尚未配置实例', icons.server)
    }

    const list = el('div', { class: 'account-settings-list' })

    for (const account of accounts) {
      const head = el(
        'div',
        { class: 'account-editor__head' },
        el(
          'div',
          {},
          el('b', { text: account.name }),
          el('small', {
            text: [account.region_name, account.enabled ? '' : '已停用']
              .filter(Boolean)
              .join(' · '),
          }),
        ),
        el(
          'div',
          { class: 'account-editor__actions' },
          iconButton({
            label: '编辑',
            icon: icons.pencil,
            onClick: () => {
              this.form = formFromAccount(account)
              this.initialFormSnapshot = JSON.stringify(this.form)
              this.formOpen = true
              this.renderContent()
            },
          }),
          iconButton({
            label: '删除',
            icon: icons.trash,
            tone: 'danger',
            onClick: () => {
              this.confirmDeleteId = this.confirmDeleteId === account.id ? null : account.id
              this.renderContent()
            },
          }),
        ),
      )

      const editor = el('div', { class: 'account-editor account-editor--row' }, head)

      if (this.confirmDeleteId === account.id) {
        editor.append(
          el(
            'div',
            { class: 'confirm-strip' },
            el('span', { text: '快照与流量历史将一并删除。' }),
            el(
              'div',
              { class: 'control-group' },
              el('button', {
                class: 'button button--secondary button--small',
                type: 'button',
                text: '取消',
                on: {
                  click: () => {
                    this.confirmDeleteId = null
                    this.renderContent()
                  },
                },
              }),
              el('button', {
                class: 'button button--danger button--small',
                type: 'button',
                text: '确认删除',
                on: { click: () => void this.deleteAccount(account.id) },
              }),
            ),
          ),
        )
      }

      list.append(editor)
    }

    return list
  }

  private buildAccountForm(): HTMLElement {
    const form = this.form
    const balanceStatus = el('b', { 'aria-hidden': 'true', text: form.dnsEnabled ? '开启' : '关闭' })
    const balanceSwitch = toggleSwitch(form.dnsEnabled, (checked) => {
      this.form.dnsEnabled = checked
      balanceStatus.textContent = checked ? '开启' : '关闭'
    })

    const scheduleStart = this.timeLine(form.scheduleStart, (value) => {
      this.form.scheduleStart = value
    }, { clearable: true })

    const scheduleStop = this.timeLine(form.scheduleStop, (value) => {
      this.form.scheduleStop = value
    }, { clearable: true })

    // 进阶模式下的两个 Cron 输入框
    const scheduleTimezone = this.settings?.timezone ?? 'UTC+8'
    const startCronEditor = cronInput({
      label: '定时开机',
      value: form.scheduleStartCron,
      timezone: scheduleTimezone,
      placeholder: '0 8 * * 1',
      onChange: (value) => {
        this.form.scheduleStartCron = value
      },
    })
    const stopCronEditor = cronInput({
      label: '定时关机',
      value: form.scheduleStopCron,
      timezone: scheduleTimezone,
      placeholder: '0 23 * * *',
      onChange: (value) => {
        this.form.scheduleStopCron = value
      },
    })

    const fields = el(
      'div',
      { class: 'form-grid account-fields' },
      field(
        '账号名称',
        this.line(form.name, (value) => {
          this.form.name = value
        }, { placeholder: '例如：香港主节点' }),
      ),
      field(
        '站点类型',
        this.picker(
          form.siteType,
          [
            { value: 'china', label: '中国站（CNY）' },
            { value: 'intl', label: '国际站（USD）' },
          ],
          (value) => {
            this.form.siteType = value
          },
        ),
      ),
      this.labeledField(
        'AccessKey ID',
        this.line(form.accessKeyId, (value) => {
          this.form.accessKeyId = value
        }, {
          type: 'password',
          placeholder: form.id === null ? 'LTAI5t…' : '留空保持不变',
        }),
        this.configuredBadge(
          form.id !== null &&
            (this.settings?.accounts.find((a) => a.id === form.id)?.access_key_id_configured ?? true),
        ),
      ),
      this.labeledField(
        'AccessKey Secret',
        this.line(form.accessKeySecret, (value) => {
          this.form.accessKeySecret = value
        }, {
          type: 'password',
          placeholder: form.id === null ? '输入 Secret' : '留空保持不变',
        }),
        this.configuredBadge(form.id !== null),
      ),
      field(
        '地域',
        this.regionPicker(form.regionId, (value) => {
          this.form.regionId = value
        }),
      ),
      field(
        '实例 ID *',
        this.line(form.instanceId, (value) => {
          this.form.instanceId = value
        }, { placeholder: 'i-bp…', required: true, masked: true }),
      ),
      field(
        '告警阈值（GB）',
        this.numberLine(
          form.trafficThresholdGb,
          (value) => {
            this.form.trafficThresholdGb = value
          },
          { min: '0', suffix: 'GB' },
        ),
      ),
      field(
        '超限动作',
        this.picker(
          form.overLimitAction,
          [
            { value: 'stop_and_notify', label: '停机并通知' },
            { value: 'notify_only', label: '仅通知' },
          ],
          (value) => {
            this.form.overLimitAction = value
          },
        ),
      ),
      el(
        'div',
        { class: 'account-fields__full account-operation-row' },
        el(
          'label',
          { class: 'field' },
          el('span', { class: 'field-label', text: '停机模式' }),
          this.picker(
            form.stopMode,
            [
              { value: 'StopCharging', label: '节省停机' },
              { value: 'KeepCharging', label: '普通停机' },
            ],
            (value) => {
              this.form.stopMode = value
            },
          ),
        ),
        el(
          'label',
          { class: 'field' },
          el('span', { class: 'field-label', text: '负载均衡' }),
          el('span', { class: 'toggle-row' }, balanceStatus, ...balanceSwitch),
        ),
      ),
      form.dnsError ? el('p', { class: 'field-hint account-fields__full', text: `最近 DDNS 错误：${form.dnsError}` }) : null,
      el(
        'div',
        { class: 'account-fields__full cron-mode-row' },
        el('span', { class: 'cron-mode-row__label', text: '定时方式' }),
        segmented<ScheduleMode>({
          value: form.scheduleMode,
          items: [
            ['simple', '每日时间'],
            ['advanced', 'Cron 表达式'],
          ],
          onChange: (value) => {
            this.form.scheduleMode = value
            this.renderContent()
          },
        }),
      ),
      ...(form.scheduleMode === 'advanced'
        ? [
            el(
              'div',
              { class: 'account-fields__full cron-stack' },
              el('span', { class: 'cron-stack__label', text: '定时开机' }),
              startCronEditor,
            ),
            el(
              'div',
              { class: 'account-fields__full cron-stack' },
              el('span', { class: 'cron-stack__label', text: '定时关机' }),
              stopCronEditor,
            ),
          ]
        : [field('每日定时开机', scheduleStart), field('每日定时关机', scheduleStop)]),
      el(
        'div',
        { class: 'account-fields__full toggle-list' },
        toggleRow({
          title: '抢占式实例保活',
          icon: icons.zap,
          checked: form.spotKeepAlive,
          onChange: (checked) => {
            this.form.spotKeepAlive = checked
          },
        }),
        toggleRow({
          title: '启用该实例',
          icon: icons.power,
          checked: form.enabled,
          onChange: (checked) => {
            this.form.enabled = checked
          },
        }),
      ),
      el(
        'p',
        { class: 'field-hint account-fields__full' },
        el('span', {
          text:
            form.scheduleMode === 'advanced'
              ? '五字段 Cron（分 时 日 月 周），留空表示不启用。保活与定时开关可同时开启：定时关机后不再拉起，定时开机后若被抢占回收则由保活补上。'
              : '时间格式 HH:MM，留空表示不启用。保活与定时开关可同时开启：定时关机后不再拉起，定时开机后若被抢占回收则由保活补上。',
        }),
      ),
    )

    return el(
      'form',
      {
        class: 'account-editor',
        on: {
          submit: (event) => {
            event.preventDefault()
            void this.submitAccount()
          },
        },
      },
      el(
        'div',
        { class: 'account-editor__head' },
        el('b', { text: form.id === null ? '新增实例' : `编辑「${form.name || form.id}」` }),
      ),
      fields,
      // 提交按钮不放这里：它复用设置弹窗的悬浮底栏（见 paintFooter）
    )
  }

  private async submitAccount(): Promise<void> {
    if (!this.settings || this.savingTab !== null) return
    const form = this.form

    if (!form.name.trim()) {
      toast('请填写账号名称', 'warn')
      return
    }
    if (form.id === null && !form.accessKeyId.trim()) {
      toast('请填写 AccessKey ID', 'warn')
      return
    }
    if (form.id === null && !form.accessKeySecret.trim()) {
      toast('新增账号必须填写 AccessKey Secret', 'warn')
      return
    }
    if (!form.instanceId.trim()) {
      toast('请填写实例 ID', 'warn')
      return
    }

    const payload: AccountInput = {
      dns: { enabled: form.dnsEnabled },
      name: form.name.trim(),
      site_type: form.siteType,
      access_key_id: form.accessKeyId.trim(),
      region_id: form.regionId,
      instance_id: form.instanceId.trim(),
      traffic_threshold_gb: form.trafficThresholdGb,
      over_limit_action: form.overLimitAction,
      stop_mode: form.stopMode,
      schedule_start_time: form.scheduleStart.trim() || null,
      schedule_stop_time: form.scheduleStop.trim() || null,
      schedule_mode: form.scheduleMode,
      schedule_start_cron: form.scheduleStartCron.trim() || null,
      schedule_stop_cron: form.scheduleStopCron.trim() || null,
      spot_keep_alive: form.spotKeepAlive,
      enabled: form.enabled,
    }
    if (form.accessKeySecret.trim()) {
      payload.access_key_secret = form.accessKeySecret.trim()
    }

    this.savingTab = 'accounts'
    this.paintFooter()
    let changed = false
    try {
      if (form.id === null) {
        const created = await api.createAccount(payload)
        // 新建账号还没有快照，不立即采集的话卡片会一直是空的，
        // 要等到下一轮 Cron（最长 5 分钟）才有数据。
        // 采集失败不阻断创建：账号已经建好了，卡片会显示「等待首次同步」。
        let collected = true
        try {
          await api.refreshAccount(created.id)
        } catch {
          collected = false
        }
        toast(
          collected ? '实例已添加' : '实例已添加，首次采集失败，可稍后手动刷新',
          collected ? 'ok' : 'warn',
        )
      } else {
        await api.updateAccount(form.id, payload)
        toast('实例已更新', 'ok')
      }
      if (this.form === form) {
        this.formOpen = false
        this.form = blankAccountForm()
        this.initialFormSnapshot = JSON.stringify(this.form)
      }
      await afterSettingsChanged()
      changed = true
    } catch (error) {
      reportError(error, '保存失败')
    } finally {
      this.savingTab = null
      if (changed && this.activeTab === 'accounts' && !this.formOpen) this.renderContent()
      this.paintFooter()
    }
  }

  private async deleteAccount(id: number): Promise<void> {
    if (!this.settings || this.savingTab !== null) return
    this.savingTab = 'accounts'
    this.paintFooter()
    let changed = false
    try {
      await api.deleteAccount(id)
      this.confirmDeleteId = null
      toast('实例已删除', 'ok')
      await afterSettingsChanged()
      changed = true
    } catch (error) {
      reportError(error, '删除失败')
    } finally {
      this.savingTab = null
      if (changed && this.activeTab === 'accounts' && !this.formOpen) this.renderContent()
      this.paintFooter()
    }
  }

  // -------------------------------------------------------------------------
  // DDNS
  // -------------------------------------------------------------------------

  private renderDdns(): void {
    const config = this.settings?.ddns
    const tokenConfigured = config?.token_configured ?? false
    replaceChildren(this.content,
      el('section', { class: 'settings-section' },
        el('div', { class: 'form-grid' },
          field('Cloudflare Zone ID', this.line(this.ddnsDraft.zoneId, value => { this.ddnsDraft.zoneId = value }, { placeholder: '域名概述中的 32 位 Zone ID' })),
          field('完整域名', this.line(this.ddnsDraft.name, value => { this.ddnsDraft.name = value }, { placeholder: 'app.example.com' })),
          this.labeledField(
            'Cloudflare API Token',
            this.line(this.ddnsDraft.token, value => { this.ddnsDraft.token = value }, {
              type: 'password',
              placeholder: tokenConfigured ? '已配置，留空保持不变' : '指定 Zone 的 DNS 编辑权限',
            }),
            this.configuredBadge(tokenConfigured),
          ),
        ),
        el('p', { class: 'field-hint', text: '保存后，在实例编辑页开启「负载均衡」。解析每五分钟随巡检同步，失败后自动重试；DNS 缓存可能使变更延后生效。' }),
      ),
    )
  }

  private async saveDdns(): Promise<void> {
    await this.runSave(
      () => api.updateDdns({
        zone_id: this.ddnsDraft.zoneId.trim(),
        name: this.ddnsDraft.name.trim(),
        ...(this.ddnsDraft.token.trim() ? { api_token: this.ddnsDraft.token.trim() } : {}),
      }),
      'DDNS 设置已保存',
      '保存 DDNS 设置失败',
    )
  }

  // -------------------------------------------------------------------------
  // 人机校验
  // -------------------------------------------------------------------------

  private renderTurnstile(): void {
    const secretConfigured = this.settings?.turnstile.secret_configured ?? false
    const siteKeyConfigured = this.settings?.turnstile.site_key_configured ?? false

    replaceChildren(
      this.content,
      el(
        'div',
        { class: 'settings-section' },
        el(
          'div',
          { class: 'form-grid settings-form' },
          this.labeledField(
            '站点公钥 Site Key',
            this.line(this.turnstileDraft.siteKey, (value) => {
              this.turnstileDraft.siteKey = value
            }, {
              type: 'password',
              placeholder: siteKeyConfigured ? '留空保持不变' : '0x4AAAAAAAA…',
            }),
            this.configuredBadge(siteKeyConfigured),
          ),
          this.labeledField(
            '私钥 Secret Key',
            this.line(this.turnstileDraft.secretKey, (value) => {
              this.turnstileDraft.secretKey = value
            }, {
              type: 'password',
              placeholder: secretConfigured ? '留空保持不变' : '0x4AAAAAAAA…',
            }),
            this.configuredBadge(secretConfigured),
          ),
        ),
        el(
          'div',
          { class: 'toggle-list' },
          toggleRow({
            title: '启用人机校验',
            icon: icons.shield,
            checked: this.turnstileDraft.enabled,
            onChange: (checked) => {
              this.turnstileDraft.enabled = checked
            },
          }),
        ),
      ),
    )
  }

  private async saveTurnstile(): Promise<void> {
    const payload: TurnstileUpdate = { enabled: this.turnstileDraft.enabled }
    const siteKey = this.turnstileDraft.siteKey.trim()
    if (siteKey) payload.site_key = siteKey
    const secretKey = this.turnstileDraft.secretKey.trim()
    if (secretKey) payload.secret_key = secretKey

    await this.runSave(
      () => api.updateTurnstile(payload),
      '人机校验设置已保存',
      '保存人机校验设置失败',
    )
  }

  // -------------------------------------------------------------------------
  // Telegram
  // -------------------------------------------------------------------------

  private renderTelegram(): void {
    const tokenConfigured = this.settings?.telegram.token_configured ?? false
    const chatConfigured = this.settings?.telegram.chat_id_configured ?? false

    replaceChildren(
      this.content,
      el(
        'div',
        { class: 'settings-section' },
        el(
          'div',
          { class: 'form-grid settings-form' },
          this.labeledField(
            'Bot Token',
            this.line(this.telegramDraft.token, (value) => {
              this.telegramDraft.token = value
            }, {
              type: 'password',
              placeholder: tokenConfigured ? '留空保持不变' : '123456:AA…',
            }),
            this.configuredBadge(tokenConfigured),
          ),
          this.labeledField(
            'Chat ID',
            this.line(this.telegramDraft.chatId, (value) => {
              this.telegramDraft.chatId = value
            }, {
              type: 'password',
              placeholder: chatConfigured ? '留空保持不变' : '-1001234567890',
            }),
            this.configuredBadge(chatConfigured),
          ),
        ),
        el(
          'div',
          { class: 'toggle-list' },
          toggleRow({
            title: '启用 Telegram 通知',
            icon: icons.send,
            checked: this.telegramDraft.enabled,
            onChange: (checked) => {
              this.telegramDraft.enabled = checked
            },
          }),
        ),
        el(
          'div',
          { class: 'notification-action-row' },
          this.asyncButton('发送测试', icons.send, 'telegram', () =>
            testNotification({ channel: 'telegram', preview: this.telegramPayload() }),
          ),
        ),
      ),
    )
  }

  private telegramPayload(): TelegramUpdate {
    const payload: TelegramUpdate = {
      enabled: this.telegramDraft.enabled,
      chat_id: this.telegramDraft.chatId.trim(),
    }
    if (this.telegramDraft.token.trim()) {
      payload.token = this.telegramDraft.token.trim()
    }
    return payload
  }

  private async saveTelegram(): Promise<void> {
    await this.runSave(
      () => api.updateTelegram(this.telegramPayload()),
      'Telegram 配置已保存',
      '保存 Telegram 配置失败',
    )
  }

  // -------------------------------------------------------------------------
  // Bark
  // -------------------------------------------------------------------------

  private renderBark(): void {
    const configured = this.settings?.bark.device_key_configured ?? false

    const levelOptions: { value: PushLevel; label: string }[] = [
      { value: 'active', label: 'active（安静）' },
      { value: 'timeSensitive', label: 'timeSensitive（时效）' },
      { value: 'critical', label: 'critical（关键）' },
    ]

    replaceChildren(
      this.content,
      el(
        'div',
        { class: 'settings-section' },
        el(
          'div',
          { class: 'form-grid settings-form' },
          field(
            'Server URL',
            this.line(this.barkDraft.serverUrl, (value) => {
              this.barkDraft.serverUrl = value
            }, { placeholder: 'https://api.day.app' }),
          ),
          this.labeledField(
            'Device Key',
            this.line(this.barkDraft.deviceKey, (value) => {
              this.barkDraft.deviceKey = value
            }, {
              type: 'password',
              placeholder: configured ? '留空保持不变' : '设备密钥',
            }),
            this.configuredBadge(configured),
          ),
          field(
            '普通通知级别',
            this.picker(this.barkDraft.normalLevel, levelOptions, (value) => {
              this.barkDraft.normalLevel = value
            }),
          ),
          field(
            '熔断告警级别',
            this.picker(this.barkDraft.alertLevel, levelOptions, (value) => {
              this.barkDraft.alertLevel = value
            }),
          ),
        ),
        el(
          'div',
          { class: 'toggle-list' },
          toggleRow({
            title: '启用 Bark 通知',
            icon: icons.phone,
            checked: this.barkDraft.enabled,
            onChange: (checked) => {
              this.barkDraft.enabled = checked
            },
          }),
        ),
        el(
          'div',
          { class: 'notification-action-row' },
          this.asyncButton('发送测试', icons.send, 'bark', () =>
            testNotification({ channel: 'bark', preview: this.barkPayload() }),
          ),
        ),
      ),
    )
  }

  private barkPayload(): BarkUpdate {
    const payload: BarkUpdate = {
      enabled: this.barkDraft.enabled,
      server_url: this.barkDraft.serverUrl.trim(),
      normal_level: this.barkDraft.normalLevel,
      alert_level: this.barkDraft.alertLevel,
    }
    if (this.barkDraft.deviceKey.trim()) {
      payload.device_key = this.barkDraft.deviceKey.trim()
    }
    return payload
  }

  private async saveBark(): Promise<void> {
    await this.runSave(() => api.updateBark(this.barkPayload()), 'Bark 配置已保存', '保存 Bark 配置失败')
  }

  // -------------------------------------------------------------------------
  // 日报
  // -------------------------------------------------------------------------

  private renderReport(): void {
    replaceChildren(
      this.content,
      el(
        'div',
        { class: 'settings-section' },
        el(
          'div',
          { class: 'form-grid report-schedule' },
          field(
            `推送时间（${this.settings?.daily_report.timezone ?? this.settings?.timezone ?? 'UTC+8'}）`,
            this.timeLine(this.reportDraft.time, (value) => {
              this.reportDraft.time = value
            }),
          ),
          toggleRow({
            title: '启用每日日报推送',
            icon: icons.bell,
            checked: this.reportDraft.enabled,
            onChange: (checked) => {
              this.reportDraft.enabled = checked
            },
          }),
        ),
        el(
          'div',
          { class: 'notification-action-row' },
          this.asyncButton('推送测试', icons.bell, 'report', () => pushDailyReport()),
        ),
      ),
    )
  }

  private async saveReport(): Promise<void> {
    if (!/^\d{1,2}:\d{2}$/.test(this.reportDraft.time.trim())) {
      toast('日报时间格式应为 HH:MM', 'warn')
      return
    }
    const timezone = this.settings?.daily_report.timezone
    await this.runSave(
      () => api.updateDailyReport(
        this.reportDraft.enabled,
        this.reportDraft.time.trim(),
        timezone && timezone !== this.settings?.timezone ? timezone : '',
      ),
      '日报设置已保存',
      '保存日报设置失败',
    )
  }

  // -------------------------------------------------------------------------
  // 日志
  // -------------------------------------------------------------------------

  /** 操作日志：筛选 + 搜索 + 清空，内容与独立的日志抽屉同源。 */
  private renderLogs(): void {
    const listHost = el('div', { class: 'log-list' })
    const errorBox = el('div', { class: 'inline-error' })
    errorBox.hidden = true

    const searchInput = el('input', {
      type: 'search',
      class: 'search-input',
      placeholder: '按账号、实例或内容筛选…',
    }) as HTMLInputElement

    let logs: ActionLog[] = []
    let filter: LogFilterKey = ''
    let keyword = ''
    let loading = false
    let pendingLoad = false
    let confirming = false

    const confirmHost = el('div', { class: 'log-confirm-host' })

    const paintList = (): void => {
      if (logs.length === 0) {
        replaceChildren(
          listHost,
          subtleEmpty(filter || keyword.trim() ? '没有匹配的日志' : '暂无日志', icons.activity),
        )
        return
      }
      replaceChildren(listHost, ...logs.map((log) => logRow(log)))
    }

    const paintConfirm = (): void => {
      if (!confirming) {
        replaceChildren(confirmHost)
        return
      }
      const scope = filter || keyword.trim() ? '当前筛选范围内的日志' : '全部日志'
      replaceChildren(
        confirmHost,
        el(
          'div',
          { class: 'confirm-strip' },
          el('span', { text: `${scope}将被永久删除，无法恢复。` }),
          el(
            'div',
            { class: 'control-group' },
            el('button', {
              class: 'button button--secondary button--small',
              type: 'button',
              text: '取消',
              on: {
                click: () => {
                  confirming = false
                  paintConfirm()
                },
              },
            }),
            el('button', {
              class: 'button button--danger button--small',
              type: 'button',
              text: '确认清空',
              on: {
                click: () => {
                  void clearLogs()
                },
              },
            }),
          ),
        ),
      )
    }

    const load = async (): Promise<void> => {
      if (loading) {
        pendingLoad = true
        return
      }
      pendingLoad = false
      loading = true
      errorBox.hidden = true
      if (logs.length === 0) replaceChildren(listHost, subtleEmpty('正在加载…', icons.spinner))
      try {
        const result = await api.logs(200, { action: filter || undefined, q: keyword })
        if (!pendingLoad) {
          logs = result
          paintList()
        }
      } catch (error) {
        errorBox.hidden = false
        errorBox.textContent = error instanceof ApiError ? error.message : '加载日志失败'
      } finally {
        loading = false
        if (pendingLoad) void load()
      }
    }

    const clearLogs = async (): Promise<void> => {
      if (loading) return
      loading = true
      let deleted = false
      confirming = false
      paintConfirm()
      errorBox.hidden = true
      try {
        const { removed } = await api.clearLogs({ action: filter || undefined, q: keyword })
        toast(removed > 0 ? `已清空 ${removed} 条日志` : '没有可清空的日志', 'ok')
        logs = []
        paintList()
        deleted = true
      } catch (error) {
        errorBox.hidden = false
        errorBox.textContent = error instanceof ApiError ? error.message : '清空日志失败'
      } finally {
        loading = false
        if (deleted || pendingLoad) void load()
      }
    }

    const filterHost = el('div', {})
    const paintFilter = (): void => {
      replaceChildren(
        filterHost,
        segmented<LogFilterKey>({
          value: filter,
          items: LOG_FILTERS,
          onChange: (value) => {
            filter = value
            confirming = false
            paintConfirm()
            paintFilter()
            void load()
          },
        }),
      )
    }

    let searchTimer: number | null = null
    let composing = false
    const clearSearchTimer = (): void => {
      if (searchTimer !== null) {
        window.clearTimeout(searchTimer)
        searchTimer = null
      }
    }
    this.clearLogSearchTimer = clearSearchTimer
    const scheduleSearch = (): void => {
      keyword = searchInput.value
      confirming = false
      paintConfirm()
      clearSearchTimer()
      searchTimer = window.setTimeout(() => {
        searchTimer = null
        if (searchInput.isConnected) void load()
      }, 250)
    }

    searchInput.addEventListener('compositionstart', () => {
      composing = true
    })
    searchInput.addEventListener('compositionend', () => {
      composing = false
      scheduleSearch()
    })
    searchInput.addEventListener('input', () => {
      if (composing) return
      scheduleSearch()
    })

    paintFilter()
    paintConfirm()

    replaceChildren(
      this.content,
      el(
        'div',
        { class: 'settings-section' },
        el(
          'div',
          { class: 'log-toolbar' },
          filterHost,
          searchInput,
          iconButton({
            label: '清空日志',
            icon: icons.trash,
            tone: 'danger',
            onClick: () => {
              confirming = true
              paintConfirm()
            },
          }),
          iconButton({
            label: '刷新日志',
            icon: icons.refresh,
            onClick: () => void load(),
          }),
        ),
        confirmHost,
        errorBox,
        listHost,
      ),
    )

    void load()
  }

  // -------------------------------------------------------------------------
  // 系统
  // -------------------------------------------------------------------------

  private renderSystem(): void {
    const tzOptions = this.settings?.timezone_options ?? []
    const tzSelect = el('select', { class: 'native-select' }) as HTMLSelectElement
    for (const option of tzOptions) {
      tzSelect.append(el('option', { value: option.value, text: option.label }))
    }
    // 服务端返回的当前值若不在选项内（例如历史配置），补进去以免显示成第一项
    if (this.timezoneDraft && !tzOptions.some((o) => o.value === this.timezoneDraft)) {
      tzSelect.prepend(
        el('option', {
          value: this.timezoneDraft,
          text: `${this.timezoneDraft}（当前）`,
        }),
      )
    }
    tzSelect.value = this.timezoneDraft
    tzSelect.addEventListener('change', () => {
      this.timezoneDraft = tzSelect.value
    })

    replaceChildren(
      this.content,
      el(
        'div',
        { class: 'settings-section' },
        el(
          'div',
          { class: 'form-grid settings-form' },
          // 外观是浏览器本地偏好，不进 D1，所以单独一颗、不参与底栏保存
          field(
            '外观主题',
            segmented<ThemeMode>({
              value: this.themeDraft,
              items: [
                ['light', '浅色'],
                ['dark', '深色'],
                ['system', '跟随系统'],
              ],
              onChange: (value) => {
                this.themeDraft = value
                setThemeMode(value)
                // 重建当前页，让分段选中态跟着变
                this.renderSystem()
              },
            }),
          ),
          field('系统时区', tzSelect),
          field(
            '日志级别',
            this.picker(
              this.advancedDraft.logLevel as 'error' | 'warn' | 'info' | 'debug',
              [
                { value: 'error', label: 'error · 仅错误' },
                { value: 'warn', label: 'warn · 含警告' },
                { value: 'info', label: 'info · 含流程' },
                { value: 'debug', label: 'debug' },
              ],
              (value) => {
                this.advancedDraft.logLevel = value
              },
            ),
          ),
          field(
            '任务锁窗口',
            this.numberLine(this.advancedDraft.jobLockMinutes, (value) => {
              this.advancedDraft.jobLockMinutes = value
            }, { min: '1', suffix: '分钟' }),
          ),
        ),
      ),
    )
  }

  private async saveSystem(): Promise<void> {
    // 时区与进阶配置是两个接口，顺序发送；任一失败就不写第二个
    const timezone = this.timezoneDraft.trim()
    const advanced = {
      log_level: this.advancedDraft.logLevel,
      job_lock_ttl_ms: Math.round(this.advancedDraft.jobLockMinutes * 60_000),
    }
    await this.runSave(
      async () => {
        await api.updateTimezone(timezone)
        return api.updateAdvanced(advanced)
      },
      '系统设置已保存',
      '保存系统设置失败',
    )
  }

  // -------------------------------------------------------------------------
  // 保存通用流程
  // -------------------------------------------------------------------------

  /**
   * 保存 → 提示 → 重新拉取设置 → 用服务端值重置草稿并重绘。
   *
   * 所有保存都走同一条路径：凭据字段保存后必须清空本地副本，
   * 避免「已保存的 Token 停留在输入框里」。
   */
  private async runSave(
    action: () => Promise<SettingsResponse>,
    successMessage: string,
    failureMessage: string,
  ): Promise<void> {
    if (!this.settings || this.savingTab !== null) return
    const savedTab = this.activeTab
    const version = this.openVersion
    this.savingTab = savedTab
    this.paintFooter()
    let changed = false
    try {
      const settings = await action()
      toast(successMessage, 'ok')
      await afterSettingsChanged(settings)
      if (version === this.openVersion) {
        this.syncDrafts(savedTab)
        changed = true
      }
    } catch (error) {
      reportError(error, failureMessage)
    } finally {
      this.savingTab = null
      if (changed && this.activeTab === savedTab) this.renderContent()
      else this.paintFooter()
    }
  }

  private paintSaving(busy: boolean): void {
    this.saveButton.disabled = busy
    replaceChildren(
      this.saveButton,
      // 空闲时纯文字，只有保存中才带转圈图标
      ...(busy
        ? [iconSvg(icons.spinner, 18, 'spin'), el('span', { text: '保存中…' })]
        : [el('span', { text: '保存更改' })]),
    )
  }
}
