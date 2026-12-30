import { relative, resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import packageJson from './package.json'

const APP_VERSION = packageJson.version

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'"
].join('; ')

/**
 * 把内核代码作为可替换单元外部化：宿主产物只保留 require('zhiliao-kernel/...')，
 * 由稳定入口 out/main/bootstrap.js 在运行时按 userData 的版本槽解析到具体 ESM bundle。
 * 这样内核自更新只写新的内核版本槽，不需要重新打包桌面二进制。
 */
function kernelExternalPlugin(): Plugin {
  const coreSrc = resolve(__dirname, 'vendor/zhiliao-core/src')
  return {
    name: 'zhiliao-kernel-external',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (source === 'zhiliao-kernel' || source.startsWith('zhiliao-kernel/')) {
        return { id: source, external: true }
      }
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!resolved || resolved.external) return null
      const id = resolved.id.split('?')[0] ?? ''
      if (!id) return null
      const rel = relative(coreSrc, id).replace(/\\/g, '/')
      if (!rel || rel.startsWith('..')) return null
      // 内核自更新的状态机 / 清单校验属于稳定引导，打包时内联进宿主而不是外部化，
      // 这样在版本槽校验之前就能运行，坏内核也无法破坏回退逻辑。
      if (rel === 'self/kernel-update.ts') return null
      return { id: `zhiliao-kernel/${rel.replace(/\.tsx?$/, '.js')}`, external: true }
    }
  }
}

/** 只在生产构建里注入 CSP；开发模式需要 Vite 的 HMR 和 React refresh 内联脚本 */
function cspPlugin(): Plugin {
  return {
    name: 'zhiliao-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return {
        html,
        tags: [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP },
            injectTo: 'head-prepend'
          }
        ]
      }
    }
  }
}

export default defineConfig({
  main: {
    plugins: [kernelExternalPlugin(), externalizeDepsPlugin()],
    resolve: {
      alias: {
        routerplus: resolve(__dirname, 'vendor/zhiliao-core/src/routerplus/typescript/src/index.ts')
      }
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          bootstrap: resolve(__dirname, 'src/main/bootstrap.ts')
        },
        output: {
          entryFileNames: '[name].js',
          codeSplitting: {
            groups: [{ name: 'desktop-skills', test: /main[\\/]skills[\\/]builtin\.ts$/ }]
          }
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    define: {
      __APP_VERSION__: JSON.stringify(APP_VERSION)
    },
    resolve: {
      alias: {
        routerplus: resolve(__dirname, 'vendor/zhiliao-core/src/routerplus/typescript/src/index.ts')
      }
    },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') }
      }
    },
    plugins: [react(), cspPlugin()]
  }
})
