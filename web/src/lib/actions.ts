/**
 * 数据操作层
 * ============================================================================
 * 所有「调用 API + 写入 store + 错误处理」的逻辑集中在这里，
 * 组件只负责渲染与转发用户事件。
 *
 * 统一约定：
 * * 任何受保护接口的 401 都会调用 `handleUnauthorized()`，把界面切回登录页；
 * * 所有失败都以 toast 形式反馈，不抛给调用方（除了需要就地展示的）；
 * * 写操作完成后自动刷新受影响的数据（概览 / 图表 / 设置）。
 */

import { ApiError, api, type NotifyPreview, type SettingsResponse } from '@/api/client'
import { store, toast } from '@/lib/store'

let settingsRequest: Promise<SettingsResponse | null> | null = null

/** 会话失效：清空数据和旧会话配置，再回到登录页获取最新的人机校验配置。 */
function handleUnauthorized(notifyUser = true): void {
  const state = store.get()
  if (state.phase === 'unauthenticated') return
  if (state.phase !== 'booting' && !state.session?.authenticated) return
  settingsRequest = null
  store.patch({
    phase: 'unauthenticated',
    bootError: '',
    session: null,
    overview: null,
    settings: null,
    overviewError: '',
  })
  void refreshLoginConfiguration()
  if (notifyUser) {
    toast('会话已失效，请重新登录', 'warn')
  }
}

/** 只刷新公开登录配置，避免把并发 401 变成重复的后台数据请求。 */
async function refreshLoginConfiguration(): Promise<void> {
  try {
    const session = await api.session()
    // 较早的 401 不应覆盖一次已经成功的新登录。
    if (store.get().phase === 'unauthenticated' && !session.authenticated) {
      store.patch({ session })
    }
  } catch {
    // 保留可填写的登录表单；用户仍可重新加载页面重试配置探测。
  }
}

/** 统一错误处理；返回是否已处理（会话失效）。 */
export function reportError(error: unknown, fallback: string): boolean {
  if (error instanceof ApiError) {
    if (error.isUnauthorized) {
      handleUnauthorized()
      return true
    }
    toast(error.message, 'danger')
    return false
  }
  toast(fallback, 'danger')
  return false
}

// ---------------------------------------------------------------------------
// 启动与会话
// ---------------------------------------------------------------------------

/** 空闲帧静默预热设置，避免与首屏概览争抢连接和 D1 调用。 */
function scheduleSettingsPrefetch(): void {
  const run = () => {
    if (store.get().phase === 'ready' && !store.get().settings) {
      void loadSettings()
    }
  }
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => run(), { timeout: 1200 })
  } else {
    globalThis.setTimeout(run, 160)
  }
}

let bootstrapRequest: Promise<void> | null = null

/** 首次加载：单次请求探测会话并带回首屏概览；瞬时故障自动重试，不误跳登录页。 */
export function bootstrap(): Promise<void> {
  return bootstrapRequest ??= runBootstrap().finally(() => {
    bootstrapRequest = null
  })
}

async function runBootstrap(): Promise<void> {
  store.patch({ phase: 'booting', bootError: '' })
  let lastError: unknown = null

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const session = await api.session(true)
      if (!session.authenticated) {
        store.patch({ session, phase: 'unauthenticated', bootError: '' })
        return
      }
      store.patch({
        session,
        overview: session.overview ?? null,
        overviewLoading: !session.overview,
        overviewError: '',
        bootError: '',
        phase: 'ready',
      })
      if (!session.overview) {
        await loadOverview()
      }
      scheduleSettingsPrefetch()
      return
    } catch (error) {
      lastError = error
      if (attempt === 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 350))
      }
    }
  }

  // 网络中断或服务端 5xx（如 MASTER_KEY 未配置）停留在启动舞台提示重试，
  // 绝不把已有登录态的用户误导至登录表单。
  const message =
    lastError instanceof ApiError
      ? lastError.message
      : '无法连接服务，请检查网络后重试'
  store.patch({ phase: 'booting', bootError: message })
}

/** 登录成功后的初始化。 */
export async function afterLogin(): Promise<void> {
  store.patch({ phase: 'ready', bootError: '' })
  await loadOverview()
  scheduleSettingsPrefetch()
}

/** 退出登录。 */
export async function logout(): Promise<void> {
  try {
    await api.logout()
    handleUnauthorized(false)
    toast('已退出登录', 'ok')
  } catch (error) {
    // 退出接口返回 401 说明服务端会话已不存在，同样视为退出成功。
    if (error instanceof ApiError && error.isUnauthorized) {
      handleUnauthorized(false)
      toast('已退出登录', 'ok')
      return
    }
    reportError(error, '退出登录失败，请重试')
  }
}

// ---------------------------------------------------------------------------
// 概览
// ---------------------------------------------------------------------------

export async function loadOverview(refreshTransitional = false): Promise<void> {
  // 静默轮询不显示加载态，只有显式调用（登录后、动作后）才置 loading
  if (!refreshTransitional) {
    store.patch({ overviewLoading: true, overviewError: '' })
  }
  try {
    const overview = await api.overview(refreshTransitional)
    store.patch({ overview, overviewLoading: false })
  } catch (error) {
    store.patch({ overviewLoading: false })
    if (error instanceof ApiError && error.isUnauthorized) {
      handleUnauthorized()
      return
    }
    store.patch({
      overviewError: error instanceof ApiError ? error.message : '加载概览失败',
    })
  }
}

// ---------------------------------------------------------------------------
// 设置
// ---------------------------------------------------------------------------

/** 首屏和打开弹窗共享当前会话的请求。失败后再次调用即可重试。 */
export function loadSettings(): Promise<SettingsResponse | null> {
  return settingsRequest ??= fetchSettings()
}

async function fetchSettings(): Promise<SettingsResponse | null> {
  const session = store.get().session
  try {
    const settings = await api.settings()
    if (store.get().session !== session) return null
    store.patch({ settings })
    return settings
  } catch (error) {
    if (store.get().session === session) reportError(error, '加载设置失败')
    return null
  } finally {
    if (store.get().session === session) settingsRequest = null
  }
}

// ---------------------------------------------------------------------------
// 动作
// ---------------------------------------------------------------------------

/** 全局刷新（异步 Job）。 */
export async function refreshAll(): Promise<void> {
  if (store.get().refreshingAll) return
  store.patch({ refreshingAll: true })
  try {
    // 后端在部分失败时返回 success + 说明文案，全部失败时才 failed。
    // 两种情况都刷新界面：失败也需要看到最新的 warning 日志。
    const job = await api.refreshAll()
    toast(job.result_msg ?? '账号已刷新', job.result_msg?.includes('注意：') ? 'warn' : 'ok')
  } catch (error) {
    reportError(error, '刷新失败')
  } finally {
    store.patch({ refreshingAll: false })
    await loadOverview()
  }
}

/** 设置保存后的统一刷新。 */
export async function afterSettingsChanged(settings?: SettingsResponse): Promise<void> {
  if (settings) {
    store.patch({ settings })
    await loadOverview()
    return
  }
  await Promise.all([loadSettings(), loadOverview()])
}

/** 单账号动作后的刷新。 */
export async function afterAccountChanged(): Promise<void> {
  await loadOverview()
}

/** 测试通知渠道。 */
export async function testNotification(input: NotifyPreview): Promise<void> {
  try {
    await api.testNotify(input)
    toast(`测试通知已发送（${input.channel}）`, 'ok')
  } catch (error) {
    reportError(error, '测试通知失败')
  }
}

/** 立即推送日报。 */
export async function pushDailyReport(): Promise<void> {
  try {
    const job = await api.pushDailyReport()
    const delivery = job.result_msg?.split('\n')[0]
    toast(delivery || '日报已推送', delivery?.includes('❌') ? 'warn' : 'ok')
  } catch (error) {
    reportError(error, '推送日报失败')
  }
}
