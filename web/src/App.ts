/**
 * 主控制台外壳
 * ============================================================================
 * 页面结构：
 *
 *   app-shell
 *   ├ topbar         品牌 · 刷新/设置/日志/退出
 *   ├ metric-strip   四格汇总（共用一张卡，竖线分隔）
 *   ├ error-banner   概览拉取失败时的重试提示
 *   └ account-grid   账号卡片
 *
 * 渲染策略：外壳只构建一次，各区块通过 `update(state)` 增量刷新，
 * 避免每次轮询都重建整棵树（会丢失滚动位置与输入焦点）。
 */

import { api, type AccountOverview } from '@/api/client'
import type { AppState } from '@/lib/store'
import { clearToasts, store, toast } from '@/lib/store'
import { brandLockup, el, iconButton, iconSvg, replaceChildren } from '@/lib/dom'
import { icons, type IconNode } from '@/lib/icons'
import { bootstrap, loadOverview, logout, refreshAll, reportError } from '@/lib/actions'
import { currentTheme, THEME_EVENT, toggleTheme } from '@/lib/theme'
import { AccountList } from '@/components/AccountCard'
import { HistoryModal } from '@/components/HistoryModal'
import { LoginModal } from '@/components/LoginModal'
import { SettingsModal } from '@/components/SettingsModal'
import { renderToasts } from '@/components/ToastStack'

/** 每分钟读取概览，自动化动作写入的过渡态由后端按需补采。 */
const OVERVIEW_POLL_MS = 60_000

/**
 * 顶栏主题切换按钮。
 *
 * 图标按当前生效主题画：浅色时显示月亮（点了变深），深色时显示太阳。
 * 「跟随系统」仍只能在设置页里选，这里只做浅/深来回切。
 */
function themeButton(onActivated?: () => void): { button: HTMLButtonElement; dispose: () => void } {
  const paint = (theme = currentTheme()): void => {
    const icon = button.querySelector('svg')
    if (icon) icon.replaceWith(iconSvg(theme === 'dark' ? icons.sun : icons.moon, 18))
    const tip = theme === 'dark' ? '切换到浅色' : '切换到深色'
    button.dataset.tip = tip
    button.setAttribute('aria-label', tip)
  }

  const button = iconButton({
    label: '切换主题',
    icon: currentTheme() === 'dark' ? icons.sun : icons.moon,
    onClick: () => {
      onActivated?.()
      paint(toggleTheme())
    },
  })
  paint()

  const sync = (): void => paint()
  window.addEventListener(THEME_EVENT, sync)
  return {
    button,
    dispose: () => window.removeEventListener(THEME_EVENT, sync),
  }
}

/** 控制台外壳。 */
export class App {
  private readonly root: HTMLElement

  private shell: HTMLElement | null = null
  private loginModal: LoginModal | null = null
  private historyModal: HistoryModal | null = null
  private settingsModal: SettingsModal | null = null

  private readonly accountList = new AccountList(
    (accountId) => this.openSettings(false, accountId),
    (account) => void this.openHistory(account),
  )

  private errorBanner: HTMLElement | null = null
  private metricStrip: HTMLElement | null = null
  private emptyCard: HTMLButtonElement | null = null
  private refreshButton: HTMLButtonElement | null = null
  private logoutButton: HTMLButtonElement | null = null
  private mobileMenuButton: HTMLButtonElement | null = null
  private disposeThemeButton: (() => void) | null = null
  private disposeMenuListeners: (() => void) | null = null
  private logoutConfirmTimer: number | null = null
  private menuOpen = false

  private pollTimer: number | null = null
  private pollInFlight = false
  private lastPhase: AppState['phase'] | null = null

  constructor(root: HTMLElement) {
    this.root = root
    store.subscribe((state) => this.onStateChange(state))
  }

  /** 启动应用：先显示启动页，再探测会话；已登录用户不经过登录表单。 */
  start(): void {
    this.lastPhase = store.get().phase
    this.switchPhase(store.get())
    void bootstrap()
    this.schedulePoll()

    document.addEventListener('visibilitychange', () => {
      if (this.pollTimer !== null) window.clearTimeout(this.pollTimer)
      this.pollTimer = null
      if (!document.hidden) void this.runPoll()
    })

    window.addEventListener('beforeunload', () => {
      if (this.pollTimer !== null) window.clearTimeout(this.pollTimer)
      clearToasts()
    })
  }

  /** 请求结束后安排下一次轮询，避免慢请求重叠。 */
  private schedulePoll(): void {
    if (this.pollTimer !== null) window.clearTimeout(this.pollTimer)
    this.pollTimer = null
    if (document.hidden) return

    this.pollTimer = window.setTimeout(() => {
      this.pollTimer = null
      void this.runPoll()
    }, OVERVIEW_POLL_MS)
  }

  private async runPoll(): Promise<void> {
    if (this.pollInFlight) return
    this.pollInFlight = true
    try {
      const state = store.get()
      if (!document.hidden && state.phase === 'ready' && !state.refreshingAll && !state.overviewLoading) {
        // 由后端当前快照决定是否补采，也能发现其它页面或 Cron 发起的动作。
        await loadOverview(true)
      }
    } finally {
      this.pollInFlight = false
      this.schedulePoll()
    }
  }

  // -------------------------------------------------------------------------
  // 状态分发
  // -------------------------------------------------------------------------

  private configureLogin(session: Readonly<AppState['session']>): void {
    if (!this.loginModal) return
    // 会话确认后才建立登录表单；未登录时首屏会话同时提供站点密钥。
    // 密钥变化（如退出后重新探测）只重建校验组件，表单与已输入的凭据保留。
    this.loginModal.configure(session?.turnstile_site_key ?? '')
  }

  private onStateChange(state: Readonly<AppState>): void {
    // 会话配置可能稍后更新（例如会话失效后重新探测），不重建表单、不打断输入。
    this.configureLogin(state.session)
    if (state.phase !== this.lastPhase) {
      this.lastPhase = state.phase
      this.switchPhase(state)
    } else if (state.phase === 'booting') {
      this.renderBooting(state)
    } else if (state.phase === 'ready') {
      this.updateShell(state)
    }

    this.settingsModal?.update(state.settings)
    renderToasts([...state.toasts])
  }

  private switchPhase(state: Readonly<AppState>): void {
    if (state.phase !== 'unauthenticated') {
      this.loginModal?.dispose()
      this.loginModal = null
    }
    this.teardownShell()

    if (state.phase === 'booting') {
      this.renderBooting(state)
      return
    }
    if (state.phase === 'unauthenticated') {
      if (!this.loginModal) this.renderLogin(state.session?.turnstile_site_key ?? '')
      this.configureLogin(state.session)
      return
    }
    this.renderShell(state)
  }

  // -------------------------------------------------------------------------
  // 启动中 / 登录
  // -------------------------------------------------------------------------

  private renderBooting(state: Readonly<AppState>): void {
    if (state.bootError) {
      replaceChildren(
        this.root,
        el(
          'div',
          { class: 'center-stage center-stage--error' },
          brandLockup(true),
          el(
            'div',
            { class: 'glass-card boot-error-card', role: 'alert' },
            el(
              'div',
              { class: 'boot-error-card__body' },
              iconSvg(icons.alert, 18),
              el('span', { text: state.bootError }),
            ),
            el('button', {
              class: 'button button--primary button--small',
              type: 'button',
              text: '重新连接',
              on: { click: () => void bootstrap() },
            }),
          ),
        ),
      )
      return
    }

    replaceChildren(
      this.root,
      el(
        'div',
        { class: 'center-stage center-stage--loading' },
        brandLockup(true),
        iconSvg(icons.spinner, 26, 'loading-glyph spin'),
      ),
    )
  }

  private renderLogin(siteKey: string): LoginModal {
    this.loginModal = new LoginModal(siteKey)
    replaceChildren(this.root, this.loginModal.element)
    return this.loginModal
  }

  // -------------------------------------------------------------------------
  // 控制台装配
  // -------------------------------------------------------------------------

  /** 打开某账号的历史流量弹窗。数据按需拉取，不进 store。 */
  private async openHistory(account: AccountOverview): Promise<void> {
    const modal = this.historyModal
    if (!modal) return
    const signal = modal.show(account.name)
    try {
      const data = await api.history(account.id, signal)
      if (!signal.aborted) modal.setData(data)
    } catch (error) {
      if (signal.aborted) return
      modal.close()
      reportError(error, '加载历史流量失败')
    }
  }

  private renderShell(state: Readonly<AppState>): void {
    this.settingsModal = new SettingsModal()
    this.historyModal = new HistoryModal()

    this.errorBanner = el('div', { class: 'error-banner', role: 'alert' })
    this.errorBanner.hidden = true

    this.metricStrip = el('section', { class: 'metric-strip' })

    this.emptyCard = el('button', {
      class: 'empty-state',
      type: 'button',
      on: { click: () => this.openSettings(true) },
    }) as HTMLButtonElement
    replaceChildren(
      this.emptyCard,
      iconSvg(icons.cloud, 35),
      el('h3', { text: '添加第一个云端实例' }),
      el('p', { text: '进入设置完成 AccessKey 与实例信息配置' }),
      el(
        'span',
        {},
        el('span', { text: '打开设置' }),
        iconSvg(icons.chevronRight, 16),
      ),
    )
    this.emptyCard.hidden = true

    this.shell = el(
      'main',
      { class: 'app-shell' },
      this.buildTopbar(),
      this.errorBanner,
      this.metricStrip,
      this.accountList.element,
      this.emptyCard,
    )

    replaceChildren(
      this.root,
      this.shell,
      this.settingsModal.element,
      this.historyModal.element,
    )
    this.updateShell(state)
  }

  /** 顶栏：品牌 + 操作区。 */
  private buildTopbar(): HTMLElement {
    this.refreshButton = iconButton({
      label: '强制刷新全部实例',
      icon: icons.refresh,
      onClick: () => {
        this.closeMenu()
        void refreshAll()
      },
    })

    const themeControl = themeButton(() => this.closeMenu())
    this.disposeThemeButton = themeControl.dispose

    this.logoutButton = iconButton({
      label: '退出登录',
      icon: icons.logout,
      onClick: () => this.handleLogoutClick(),
    })

    const actions = el(
      'div',
      { class: 'topbar-actions', id: 'dashboard-actions' },
      this.refreshButton,
      themeControl.button,
      iconButton({
        label: '设置',
        icon: icons.settings,
        onClick: () => this.openSettings(),
      }),
      this.logoutButton,
    )

    this.mobileMenuButton = iconButton({
      label: '菜单',
      icon: icons.menu,
      className: 'mobile-menu',
      onClick: () => this.toggleMenu(),
    })
    this.mobileMenuButton.setAttribute('aria-expanded', 'false')
    this.mobileMenuButton.setAttribute('aria-controls', 'dashboard-actions')

    const header = el(
      'header',
      { class: 'topbar' },
      brandLockup(),
      actions,
      this.mobileMenuButton,
    )

    const onDocPointerDown = (event: PointerEvent): void => {
      if (!this.menuOpen) return
      if (event.target instanceof Node && header.contains(event.target)) return
      this.closeMenu()
    }
    const onDocKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && this.menuOpen) this.closeMenu()
    }
    document.addEventListener('pointerdown', onDocPointerDown)
    document.addEventListener('keydown', onDocKeyDown)
    this.disposeMenuListeners = () => {
      document.removeEventListener('pointerdown', onDocPointerDown)
      document.removeEventListener('keydown', onDocKeyDown)
    }

    return header
  }

  private resetLogoutConfirm(): void {
    if (this.logoutConfirmTimer !== null) {
      window.clearTimeout(this.logoutConfirmTimer)
      this.logoutConfirmTimer = null
    }
    if (!this.logoutButton) return
    this.logoutButton.classList.remove('icon-button--danger', 'is-armed')
    this.logoutButton.dataset.tip = '退出登录'
    this.logoutButton.setAttribute('aria-label', '退出登录')
  }

  private handleLogoutClick(): void {
    if (this.logoutConfirmTimer !== null) {
      this.resetLogoutConfirm()
      this.closeMenu()
      void logout()
      return
    }
    if (!this.logoutButton) return
    this.logoutButton.classList.add('icon-button--danger', 'is-armed')
    this.logoutButton.dataset.tip = '再次点击退出登录'
    this.logoutButton.setAttribute('aria-label', '再次点击退出登录')
    if (window.matchMedia('(hover: none)').matches) {
      toast('再次点击以确认退出登录', 'warn', 2800)
    }
    this.logoutConfirmTimer = window.setTimeout(() => this.resetLogoutConfirm(), 3200)
  }

  private toggleMenu(): void {
    this.menuOpen = !this.menuOpen
    const actions = this.shell?.querySelector('.topbar-actions')
    actions?.classList.toggle('open', this.menuOpen)
    if (this.mobileMenuButton) {
      this.mobileMenuButton.setAttribute('aria-expanded', String(this.menuOpen))
    }
  }

  private closeMenu(): void {
    if (!this.menuOpen) return
    this.menuOpen = false
    this.shell?.querySelector('.topbar-actions')?.classList.remove('open')
    this.mobileMenuButton?.setAttribute('aria-expanded', 'false')
  }

  private openSettings(startWithAdd = false, editAccountId?: number): void {
    this.closeMenu()
    void this.settingsModal?.open(store.get().settings, startWithAdd, editAccountId)
  }

  private updateShell(state: Readonly<AppState>): void {
    const overview = state.overview
    const accounts = overview?.accounts ?? []

    if (this.refreshButton) {
      this.refreshButton.disabled = state.refreshingAll || state.overviewLoading
    }

    const initialLoading = overview === null && state.overviewLoading
    this.renderErrorBanner(state)
    this.renderMetrics(accounts, overview?.total_traffic_gb ?? 0, initialLoading)
    this.renderEmptyState(state, accounts)
    this.accountList.render(accounts)
  }

  private renderErrorBanner(state: Readonly<AppState>): void {
    const banner = this.errorBanner
    if (!banner) return

    const hasError = state.overviewError.length > 0
    banner.hidden = !hasError
    if (!hasError) {
      banner.replaceChildren()
      return
    }

    replaceChildren(
      banner,
      iconSvg(icons.alert, 16),
      el('span', { text: state.overviewError }),
      el('button', {
        class: 'button button--secondary button--small',
        type: 'button',
        text: '重试',
        on: { click: () => void loadOverview() },
      }),
    )
  }

  /** 四格汇总。 */
  private renderMetrics(accounts: AccountOverview[], totalUsedGb: number, loading = false): void {
    if (!this.metricStrip) return

    let running = 0
    let triggered = 0
    for (const account of accounts) {
      if (account.threshold_triggered) triggered += 1
      for (const instance of account.instances) {
        if (instance.status.toLowerCase() === 'running') running += 1
      }
    }

    const metric = (options: {
      icon: IconNode
      label: string
      value: string
      suffix: string
      tone: string
    }): HTMLElement =>
      el(
        'article',
        { class: `metric metric--${options.tone}` },
        el('span', { class: 'metric-icon' }, iconSvg(options.icon, 20)),
        el(
          'div',
          {},
          el('label', { text: options.label }),
          el(
            'strong',
            {},
            options.value,
            options.suffix ? el('small', { text: options.suffix }) : null,
          ),
        ),
      )

    replaceChildren(
      this.metricStrip,
      metric({
        icon: icons.server,
        label: '实例总数',
        value: loading ? '—' : String(accounts.length),
        suffix: loading ? '' : '台',
        tone: 'blue',
      }),
      metric({
        icon: icons.activity,
        label: '运行中',
        value: loading ? '—' : String(running),
        suffix: loading ? '' : '台',
        tone: 'green',
      }),
      metric({
        icon: icons.chart,
        label: '累计流量',
        value: loading ? '—' : totalUsedGb.toFixed(1),
        suffix: loading ? '' : 'GB',
        tone: 'cyan',
      }),
      metric({
        icon: icons.alert,
        label: '阈值告警',
        value: loading ? '—' : String(triggered),
        suffix: loading ? '' : '项',
        tone: triggered > 0 ? 'red' : 'amber',
      }),
    )
  }

  private renderEmptyState(state: Readonly<AppState>, accounts: AccountOverview[]): void {
    const card = this.emptyCard
    if (!card) return

    // overview 为 null 说明还没拿到过任何数据，此时显示空状态会误导用户
    const empty =
      state.phase === 'ready' &&
      state.overview !== null &&
      !state.overviewLoading &&
      accounts.length === 0
    card.hidden = !empty
  }

  // -------------------------------------------------------------------------
  // 清理
  // -------------------------------------------------------------------------

  private teardownShell(): void {
    this.resetLogoutConfirm()
    this.disposeThemeButton?.()
    this.disposeThemeButton = null
    this.disposeMenuListeners?.()
    this.disposeMenuListeners = null
    this.historyModal?.dispose()
    this.historyModal = null
    this.settingsModal?.close()
    this.settingsModal = null
    this.shell = null
    this.errorBanner = null
    this.metricStrip = null
    this.emptyCard = null
    this.refreshButton = null
    this.logoutButton = null
    this.mobileMenuButton = null
    this.menuOpen = false
    clearToasts()
  }
}
