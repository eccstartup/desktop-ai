import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup-env.ts'],
    testTimeout: 20000
  },
  resolve: {
    alias: {
      electron: resolve(dirname(fileURLToPath(import.meta.url)), 'test/electron-mock.ts'),
      routerplus: resolve(dirname(fileURLToPath(import.meta.url)), 'vendor/zhiliao-core/src/routerplus/typescript/src/index.ts')
    }
  }
})
