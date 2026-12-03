import { App } from '@/App'
import { mustGetById } from '@/lib/dom'
import { initTheme } from '@/lib/theme'
import './style.css'

/**
 * 应用入口。
 *
 * 1. 接管主题：首屏颜色已由 `theme-init.js` 落地，这里只装运行时同步
 *    （跟随系统、跨标签页）；
 * 2. 拿到挂载点并启动外壳：单次会话探测若已登录则直接带回首屏概览，
 *    未登录且启用了 Turnstile 时才由登录组件按需加载挑战脚本。
 */
initTheme()

const root = mustGetById('app')
const app = new App(root)
app.start()
