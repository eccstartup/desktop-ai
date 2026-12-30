import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, describe, expect, it } from 'vitest'
import { getMainAgent } from '../src/main/agents/identity-registry'
import { ensureDesktopSelfState, desktopSelfStore } from '../src/main/self/desktop-self'
import {
  abandonEvolutionCandidate,
  listEvolutionCandidates,
  mergeEvolutionCandidate,
  reviewEvolutionCandidate,
  selfUpdateFromCandidate,
  type CommandResult
} from '../src/main/self/self-update'
import { setRepoTrusted } from '../src/main/code/trust'
import { createEvolutionWorktree } from '../src/main/code/worktree'
import { EvolutionManager } from '../vendor/zhiliao-core/src/self/index'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-self-update-desktop-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData
process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'

const agentId = getMainAgent().id

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

function makeRepo(version = '9.9.9'): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-self-update-repo-'))
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true })
  fs.writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ name: 'zhiliao', version, scripts: { typecheck: 'echo ok', dist: 'echo ok' } }, null, 2)
  )
  fs.writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const answer = 1\n')
  fs.writeFileSync(path.join(repo, 'scripts', 'package.sh'), '#!/usr/bin/env bash\necho package\n')
  git(repo, ['init', '-q'])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'user.name', 'Test'])
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-q', '-m', 'init'])
  setRepoTrusted(repo, true)
  return fs.realpathSync(repo)
}

async function makeCandidate(
  repo: string,
  title: string,
  change: { file: string; content: string }
): Promise<{ evolutionId: string; commit: string; worktree: string; branch: string }> {
  ensureDesktopSelfState(agentId)
  const created = await createEvolutionWorktree(repo, agentId)
  if (!created.ok) throw new Error(created.error)
  const worktree = created.worktree.root
  fs.writeFileSync(path.join(worktree, change.file), change.content)
  git(worktree, ['add', '-A'])
  git(worktree, ['commit', '-q', '-m', `candidate ${title}`])
  const commit = git(worktree, ['rev-parse', 'HEAD'])
  const manager = new EvolutionManager({ store: desktopSelfStore(agentId) })
  const evolution = manager.createEvolution({
    title,
    rung: 5,
    evidence: [{ kind: 'test', summary: '测试证据' }],
    acceptanceCriteria: ['改动可验证'],
    expectedEffect: '让知了更好用',
    candidate: {
      commit,
      branch: created.worktree.branch,
      worktree,
      expectedChange: '让知了更好用'
    },
    source: 'test'
  })
  return { evolutionId: evolution.id, commit, worktree, branch: created.worktree.branch }
}

afterAll(() => {
  fs.rmSync(testData, { recursive: true, force: true })
})

describe('desktop self-update candidates', () => {
  it('lists, reviews, merges and abandons layer 5–6 candidates', async () => {
    const repo = makeRepo()
    const merged = await makeCandidate(repo, '改进自我模型', {
      file: 'src/app.ts',
      content: 'export const answer = 2\n'
    })
    const snapshot = await listEvolutionCandidates(agentId)
    const item = snapshot.candidates.find(
      (candidate) => candidate.evolutionId === merged.evolutionId
    )
    expect(item).toBeTruthy()
    expect(item?.files).toEqual(['src/app.ts'])
    expect(item?.selfRepo).toBe(true)
    expect(item?.protectedFiles).toEqual([])
    expect(item?.merged).toBe(false)
    expect(item?.mergeable).toBe(true)

    const detail = await reviewEvolutionCandidate(agentId, merged.evolutionId)
    if ('ok' in detail && detail.ok === false) throw new Error(detail.error)
    expect(detail.patch).toContain('export const answer = 2')
    expect(detail.patchTruncated).toBe(false)

    const first = await mergeEvolutionCandidate(agentId, merged.evolutionId)
    expect(first.ok).toBe(true)
    expect(first.merged).toBe(true)
    expect(fs.readFileSync(path.join(repo, 'src/app.ts'), 'utf8')).toContain('answer = 2')
    const again = await mergeEvolutionCandidate(agentId, merged.evolutionId)
    expect(again.ok).toBe(true)
    expect(again.merged).toBe(true)
    // 已合并的候选不能从放弃入口悄悄回退主工作区。
    expect((await abandonEvolutionCandidate(agentId, merged.evolutionId)).ok).toBe(false)

    const abandoned = await makeCandidate(repo, '试验性改动', {
      file: 'src/app.ts',
      content: 'export const answer = 3\n'
    })
    const result = await abandonEvolutionCandidate(agentId, abandoned.evolutionId)
    expect(result.ok).toBe(true)
    expect(fs.existsSync(abandoned.worktree)).toBe(false)
    expect(
      git(repo, ['branch', '--list', abandoned.branch])
    ).toBe('')
    const manager = new EvolutionManager({ store: desktopSelfStore(agentId) })
    expect(manager.get(abandoned.evolutionId)?.status).toBe('abandoned')
  })

  it('stops self-update when the candidate touches signing / build / permission files', async () => {
    const repo = makeRepo()
    const candidate = await makeCandidate(repo, '修改打包脚本', {
      file: 'scripts/package.sh',
      content: '#!/usr/bin/env bash\necho changed\n'
    })
    const calls: string[] = []
    const result = await selfUpdateFromCandidate(agentId, candidate.evolutionId, {
      deps: {
        runCommand: async (command, args): Promise<CommandResult> => {
          calls.push(`${command} ${args.join(' ')}`)
          return { ok: true, exitCode: 0, stdout: '', stderr: '' }
        }
      }
    })
    expect(result.ok).toBe(false)
    expect(result.stage).toBe('validate')
    expect(result.protectedFiles).toEqual(['scripts/package.sh'])
    expect(calls).toEqual([])
  })

  it('uses only the host command allowlist and hands the self-signed build to the updater', async () => {
    const repo = makeRepo('9.9.9')
    const candidate = await makeCandidate(repo, '增加一个小功能', {
      file: 'src/app.ts',
      content: 'export const answer = 4\n'
    })
    const calls: string[] = []
    let handoffVersion = ''
    let stopped: string | undefined
    const result = await selfUpdateFromCandidate(agentId, candidate.evolutionId, {
      deps: {
        appVersion: () => '8.0.0',
        prepareHandoff: (input) => {
          handoffVersion = input.version
        },
        runCommand: async (command, args, options): Promise<CommandResult> => {
          calls.push(`${command} ${args.join(' ')}`)
          expect(options.cwd).toBe(repo)
          if (args.includes('dist')) {
            const version = JSON.parse(
              fs.readFileSync(path.join(repo, 'package.json'), 'utf8')
            ).version as string
            fs.mkdirSync(path.join(repo, 'dist'), { recursive: true })
            fs.writeFileSync(path.join(repo, 'dist', `zhiliao-${version}-arm64.dmg`), 'dmg')
            options.onOutput?.('built\n')
          }
          return { ok: true, exitCode: 0, stdout: 'ok', stderr: '' }
        },
        install: async (dmgPath, version) => {
          expect(fs.existsSync(dmgPath)).toBe(true)
          expect(version).toBe('9.9.9')
          return { ok: true, delegated: true, slotId: 'slot', requestId: 'req' }
        },
        stopForUpdate: (reason) => {
          stopped = reason
        }
      }
    })
    expect(result.ok).toBe(true)
    expect(result.restarting).toBe(true)
    expect(result.version).toBe('9.9.9')
    expect(handoffVersion).toBe('9.9.9')
    expect(stopped).toBe('update')
    expect(calls).toEqual(['npm run typecheck', 'npm run dist'])
    expect(fs.readFileSync(path.join(repo, 'src/app.ts'), 'utf8')).toContain('answer = 4')
  })

  it('bumps the version and reports a missing supervisor without claiming success', async () => {
    const repo = makeRepo('1.0.0')
    const candidate = await makeCandidate(repo, '修复一个小问题', {
      file: 'src/app.ts',
      content: 'export const answer = 5\n'
    })
    const calls: string[] = []
    const result = await selfUpdateFromCandidate(agentId, candidate.evolutionId, {
      deps: {
        appVersion: () => '1.0.0',
        prepareHandoff: () => undefined,
        runCommand: async (command, args): Promise<CommandResult> => {
          calls.push(`${command} ${args.join(' ')}`)
          if (args[0] === 'version') {
            const pkgFile = path.join(repo, 'package.json')
            const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as { version: string }
            pkg.version = '1.0.1'
            fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2))
          }
          if (args.includes('dist')) {
            fs.mkdirSync(path.join(repo, 'dist'), { recursive: true })
            fs.writeFileSync(path.join(repo, 'dist', 'zhiliao-1.0.1-arm64.dmg'), 'dmg')
          }
          return { ok: true, exitCode: 0, stdout: '', stderr: '' }
        },
        install: async () => ({
          ok: false,
          delegated: false,
          reason: '监督者未安装'
        })
      }
    })
    expect(result.ok).toBe(false)
    expect(result.stage).toBe('install')
    expect(result.version).toBe('1.0.1')
    expect(result.dmgPath).toContain('zhiliao-1.0.1-arm64.dmg')
    expect(calls[0]).toBe('npm version patch --no-git-tag-version')
    expect(calls).toContain('npm run typecheck')
    expect(JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version).toBe('1.0.1')
  })
})
