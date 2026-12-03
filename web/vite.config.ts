import { fileURLToPath, URL } from 'node:url'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { defineConfig } from 'vite'

const themeInitPath = fileURLToPath(new URL('./src/theme-init.ts', import.meta.url))
const themeScript = () => stripTypeScriptTypes(readFileSync(themeInitPath, 'utf8'))

/**
 * 前端构建配置（纯 TypeScript，无框架）。
 *
 * 样式是手写 CSS（`src/style.css`），不经过任何 utility 框架的按需扫描 ——
 * 类名全部显式写出来，产物里不会有「没被扫到就丢样式」的隐患。
 *
 * 产物输出到 `web/dist`，由 Worker 的 `ASSETS` 绑定托管
 * （见根目录 wrangler.toml 的 `[assets]`）。
 *
 * `server.proxy` 只在 `bun run dev:web` 时生效：把 /api 转发到
 * 本地 wrangler dev（默认 8787）。前端与 API 必须同源——会话 Cookie 是
 * SameSite=Strict，跨端口会被浏览器丢弃。
 */
export default defineConfig({
  plugins: [{
    name: 'theme-init',
    configureServer(server) {
      server.middlewares.use('/theme-init.js', (_request, response) => {
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
        response.end(themeScript())
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'theme-init.js', source: themeScript() })
    },
    transformIndexHtml: {
      order: 'post',
      handler: () => [{ tag: 'script', attrs: { src: '/theme-init.js' }, injectTo: 'head-prepend' }],
    },
  }],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        // ECharts 单独分包，避免主 chunk 过大
        manualChunks(id) {
          if (id.includes('node_modules/echarts') || id.includes('node_modules/zrender')) {
            return 'echarts'
          }
          if (id.includes('node_modules/lucide')) {
            return 'icons'
          }
          return undefined
        },
      },
    },
    chunkSizeWarningLimit: 900,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
    },
  },
})
