import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

function plan(version: string, ...args: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'zhiliao-release-'))
  try {
    mkdirSync(join(root, 'scripts'))
    copyFileSync('scripts/release-mac.sh', join(root, 'scripts/release-mac.sh'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version }))
    return spawnSync('bash', ['scripts/release-mac.sh', ...args, '--plan'], {
      cwd: root, encoding: 'utf8'
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

it('keeps the stable and nightly tags, assets and GitHub flags separate', () => {
  const stable = plan('1.2.3')
  expect(stable.status).toBe(0)
  expect(stable.stdout).toContain('stable v1.2.3 --latest\n')
  const preview = plan('1.2.3-nightly.10', '--nightly', '--replace')
  expect(preview.status).toBe(0)
  expect(preview.stdout).toContain('nightly v1.2.3-nightly.10 --prerelease --latest=false')
  expect(preview.stdout).toContain('dist/zhiliao-1.2.3-nightly.10-arm64.dmg')
})

it('rejects channel mistakes before building or touching git', () => {
  expect(plan('1.2.3-nightly.1').status).toBe(2)
  expect(plan('1.2.3', '--nightly').status).toBe(2)
  expect(plan('1.2.3', '--nighty').status).toBe(2)
})
