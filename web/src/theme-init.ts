import type { ThemeMode } from './lib/theme'

// 编译成普通外部脚本，在样式表之前同步执行，避免深色首屏闪白。
;(function () {
  const STORAGE_KEY = 'cdt-monitor.appearance.v1'

  let mode: ThemeMode = 'system'
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    const saved: unknown = raw ? JSON.parse(raw) : null
    const value = saved && typeof saved === 'object' && 'mode' in saved ? saved.mode : null
    if (value === 'light' || value === 'dark') mode = value
  } catch {
    /* 读不到就用跟随系统 */
  }

  const theme =
    mode === 'light' || mode === 'dark'
      ? mode
      : window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'

  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
})()
