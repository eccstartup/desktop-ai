/**
 * 桌面应用的稳定引导入口。
 *
 * 它只负责：设定应用名 → 安装内核版本槽解析器 → 预加载并核验所选内核 bundle →
 * 再加载真正的宿主入口。宿主业务代码（以及它静态引用的内核模块）都在这之后
 * 才求值，因此替换 userData 中的内核版本槽不需要重建 Electron 二进制。
 */

import Module from 'node:module'
import { app } from 'electron'
import { installKernelResolver, preflightKernel } from './kernel/loader'

app.setName('知了')
try {
  installKernelResolver()
  preflightKernel()
} catch (err) {
  console.error('[知了] 内核启动失败：', err)
  app.exit(1)
  throw err
}

const localRequire = (Module as unknown as { createRequire: (file: string) => NodeRequire }).createRequire(__filename)
localRequire('./index.js')
