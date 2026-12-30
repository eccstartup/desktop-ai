import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { codeWorkspace } from '../src/main/code/service'
import { isRepoOrWorktreeTrusted, isRepoTrusted, listTrustedRepos, setRepoTrusted } from '../src/main/code/trust'
import { createEvolutionWorktree, removeEvolutionWorktree } from '../src/main/code/worktree'
import {
  forgetCodeProject,
  listCodeProjectsView,
  rememberCodeProject,
  setCodeProjectPinned,
  setCurrentCodeProject
} from '../src/main/code/projects'
import { applyCodeModePlan } from '../src/main/code/mode'
import { identityMirrorToPng } from '../src/main/self/identity-image'
import { agentRuntime } from '../src/main/agent/runtime'
import type { TaskCapabilityPlan } from '../vendor/zhiliao-core/src/capability/types'
import type { ToolPolicyContext } from '../src/main/capability/tool-policy'
import type { ToolSpec } from '../src/shared/agent'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-code-desktop-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData
process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'

function sse(events: unknown[]): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function finishStream(): Response {
  return sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_finish', function: { name: 'finish', arguments: '{"summary":"完成"}' } }
            ]
          }
        }
      ]
    }
  ])
}

function makeRepo(): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-code-repo-'))
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { test: 'node -e "process.exit(0)"' } }))
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const answer = 1\n')
  fs.writeFileSync(path.join(repo, '.gitignore'), '.cache/\n')
  fs.mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'src', 'deep', 'feature.js'), 'export const feature = true\n')
  const git = (args: string[]): void => {
    execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  }
  git(['init', '-q'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Test'])
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'init'])
  return fs.realpathSync(repo)
}

const repo = makeRepo()
const originalFetch = globalThis.fetch

describe('desktop code workspace service', () => {
  beforeAll(() => {
    // 其它测试可能登记过同一路径：先确保从干净状态开始。
    setRepoTrusted(repo, false)
  })

  afterAll(() => {
    globalThis.fetch = originalFetch
    fs.rmSync(testData, { recursive: true, force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  })

  it('blocks editing until the repository is explicitly trusted and the user starts coding', async () => {
    const before = await codeWorkspace.assess(repo)
    expect(before.allowsEditing).toBe(false)
    expect(before.blockers.some((c) => c.id === 'trusted-repository')).toBe(true)
    expect(before.workspace.trusted).toBe(false)

    setRepoTrusted(repo, true, 'test')
    expect(isRepoTrusted(repo)).toBe(true)
    expect(listTrustedRepos().some((r) => r.path === repo)).toBe(true)

    // 登记信任只解决环境确认；没有用户开工意图时仍是 preparing。
    const preparing = await codeWorkspace.assess(repo)
    expect(preparing.state).toBe('preparing')
    expect(preparing.allowsEditing).toBe(false)

    codeWorkspace.authorize(repo, 'user')
    const ready = await codeWorkspace.assess(repo)
    expect(ready.state).toBe('ready')
    expect(ready.allowsEditing).toBe(true)
    expect(ready.workspace.trusted).toBe(true)
    expect(ready.basis).toBe('host-observed')

    // 取消信任后立即收回编辑能力。
    setRepoTrusted(repo, false)
    const blocked = await codeWorkspace.assess(repo)
    expect(blocked.allowsEditing).toBe(false)
    expect(blocked.state).toBe('blocked')
  })

  it('saves with preimage check, reports conflicts, lists tree, stages and runs commands', async () => {
    setRepoTrusted(repo, true, 'test')
    codeWorkspace.authorize(repo, 'user')
    const file = await codeWorkspace.read(repo, 'app.js')
    const saved = await codeWorkspace.save({
      root: repo,
      path: 'app.js',
      content: 'export const answer = 2\n',
      expectedSha256: file.sha256
    })
    expect(saved.ok).toBe(true)
    expect(saved.file?.content).toContain('answer = 2')
    expect(fs.readFileSync(path.join(repo, 'app.js'), 'utf8')).toContain('answer = 2')

    const conflict = await codeWorkspace.save({
      root: repo,
      path: 'app.js',
      content: 'export const answer = 3\n',
      expectedSha256: file.sha256
    })
    expect(conflict.ok).toBe(false)
    expect(conflict.conflict).toBe(true)
    expect(fs.readFileSync(path.join(repo, 'app.js'), 'utf8')).toContain('answer = 2')

    const tree = await codeWorkspace.tree(repo)
    const node = tree.entries.find((entry) => entry.path === 'app.js')
    expect(node?.status).toBe('modified')
    // Git 忽略的缓存目录不进入文件树，也不占用文件树名额。
    fs.mkdirSync(path.join(repo, '.cache', 'dotnet'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.cache', 'dotnet', 'cache.bin'), 'ignored')
    fs.writeFileSync(path.join(repo, 'src', 'deep', 'new-file.js'), 'export const fresh = true\n')
    const visibleTree = await codeWorkspace.tree(repo)
    expect(visibleTree.truncated).toBe(false)
    expect(visibleTree.entries.some((entry) => entry.path.startsWith('.cache'))).toBe(false)
    const srcDir = visibleTree.entries.find((entry) => entry.path === 'src')
    expect(srcDir?.kind).toBe('directory')
    expect(srcDir?.changedCount).toBe(1)
    expect(visibleTree.entries.find((entry) => entry.path === 'src/deep')).toBeTruthy()
    expect(visibleTree.entries.find((entry) => entry.path === 'src/deep/new-file.js')?.status).toBe('untracked')

    const diff = await codeWorkspace.diff({ root: repo, path: 'app.js', scope: 'all' })
    expect(diff.ok).toBe(true)
    expect(diff.text).toContain('answer = 2')
    expect(diff.text).toContain('answer = 1')

    const stage = await codeWorkspace.gitAction({ root: repo, action: 'stage', paths: ['app.js'] })
    expect(stage.ok).toBe(true)
    expect(stage.git?.status.staged.some((c) => c.path === 'app.js')).toBe(true)
    const unstage = await codeWorkspace.gitAction({ root: repo, action: 'unstage', paths: ['app.js'] })
    expect(unstage.ok).toBe(true)

    const userRun = await codeWorkspace.run({ root: repo, command: 'echo hello-user', source: 'user' })
    expect(userRun.run?.ok).toBe(true)
    expect(userRun.run?.stdout).toContain('hello-user')
    expect(userRun.run?.source).toBe('user')

    const agentRun = await codeWorkspace.run({
      root: repo,
      command: 'node -e "console.log(\'hello-agent\')"',
      source: 'agent'
    })
    expect(agentRun.run?.ok).toBe(true)
    expect(agentRun.run?.stdout).toContain('hello-agent')
    expect(agentRun.run?.source).toBe('agent')
    const runs = codeWorkspace.listRuns(repo)
    expect(runs.filter((r) => r.source === 'user').length).toBeGreaterThan(0)
    expect(runs.filter((r) => r.source === 'agent').length).toBeGreaterThan(0)
  })

  it('remembers, pins, forgets projects and resolves the current code project', () => {
    const second = makeRepo()
    try {
      expect(setCurrentCodeProject(repo)).toBe(repo)
      expect(codeWorkspace.resolveRoot()).toBe(repo)

      rememberCodeProject(second)
      setCodeProjectPinned(second, true)
      let view = listCodeProjectsView()
      expect(view.currentRoot).toBe(repo)
      expect(view.projects.find((item) => item.root === second)?.pinned).toBe(true)
      // 固定项目排在最近打开的项目前面。
      expect(view.projects[0]?.root).toBe(second)

      expect(setCurrentCodeProject(second)).toBe(second)
      expect(codeWorkspace.resolveRoot()).toBe(second)
      expect(listCodeProjectsView().projects.find((item) => item.root === second)?.isCurrent).toBe(true)

      expect(forgetCodeProject(second)).toBe(true)
      view = listCodeProjectsView()
      expect(view.projects.some((item) => item.root === second)).toBe(false)
      expect(view.currentRoot).toBe(repo)
      expect(codeWorkspace.resolveRoot()).toBe(repo)
      expect(() => setCurrentCodeProject(path.join(second, 'missing'))).toThrow('项目目录不存在')
    } finally {
      fs.rmSync(second, { recursive: true, force: true })
    }
  })

  it('keeps only the kernel code toolset in code mode and respects read-only profiles', () => {
    const spec = (name: string, risk: ToolSpec['risk']): ToolSpec => ({
      name,
      description: name,
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
      risk
    })
    const specs = [
      spec('fs_read', 'safe'),
      spec('shell', 'exec'),
      spec('finish', 'safe'),
      spec('code_read', 'safe'),
      spec('code_apply_patch', 'write'),
      spec('code_verify', 'exec')
    ]
    const plan: TaskCapabilityPlan = {
      taskId: 't1',
      agentId: 'main',
      revision: 'base',
      source: 'chat',
      tools: ['fs_read', 'shell', 'finish', 'code_read'],
      skills: [],
      context: [],
      triggers: [],
      sessions: [],
      grants: {},
      provenance: {},
      excluded: [],
      createdAt: 0
    }
    const policy = {
      source: 'chat',
      cuaEnabled: false,
      env: {
        tools: { enabled: ['fs_read', 'shell', 'finish'] },
        permissionProfile: { id: 'default', name: '默认', description: '' }
      },
      features: { memory: true, skills: true, web: true }
    } as unknown as ToolPolicyContext
    const result = applyCodeModePlan({ plan, specs, policy })
    expect(result.tools).toContain('finish')
    expect(result.tools).toContain('code_read')
    expect(result.tools).toContain('code_apply_patch')
    expect(result.tools).toContain('code_verify')
    expect(result.tools).not.toContain('fs_read')
    expect(result.tools).not.toContain('shell')
    expect(result.excluded.some((e) => e.name === 'fs_read' && e.code === 'code_mode')).toBe(true)
    expect(result.revision).not.toBe('base')

    const readonly = applyCodeModePlan({
      plan,
      specs,
      policy: {
        ...policy,
        env: {
          ...policy.env,
          permissionProfile: {
            id: 'readonly',
            name: '只读',
            description: '',
            allowRisks: ['safe', 'network']
          }
        }
      } as ToolPolicyContext
    })
    expect(readonly.tools).toContain('code_read')
    expect(readonly.tools).not.toContain('code_apply_patch')
    expect(readonly.tools).not.toContain('code_verify')
  })

  it('creates an isolated trusted worktree for autonomous evolution readiness', async () => {
    setRepoTrusted(repo, true, 'test')
    const created = await createEvolutionWorktree(repo, 'zhiliao')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.worktree.root).not.toBe(repo)
    expect(created.worktree.branch).toMatch(/^zhiliao\/evolution-/)
    expect(isRepoOrWorktreeTrusted(created.worktree.root)).toBe(true)
    expect(isRepoTrusted(created.worktree.root)).toBe(false)
    const readiness = await codeWorkspace.assess(created.worktree.root, {
      mode: 'evolution',
      authorized: true,
      goal: '改进入代码工作台'
    })
    expect(readiness.workspace.isolatedWorktree).toBe(true)
    expect(readiness.workspace.trusted).toBe(true)
    expect(readiness.blockers.some((c) => c.id === 'isolated-worktree')).toBe(false)
    expect(readiness.allowsEditing).toBe(true)
    const removed = await removeEvolutionWorktree(created.worktree.root)
    expect(removed.ok).toBe(true)

    setRepoTrusted(repo, false)
    const denied = await createEvolutionWorktree(repo, 'zhiliao')
    expect(denied.ok).toBe(false)
    setRepoTrusted(repo, true, 'test')
  })

  it('renders the identity mirror as a PNG image for multimodal requests', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="60"><rect width="160" height="60" fill="#f6f4ef"/><text x="10" y="32">知了</text></svg>'
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
    const png = await identityMirrorToPng(dataUrl)
    expect(png?.mimeType).toBe('image/png')
    expect(png?.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(png?.width).toBe(160)
    expect(png?.height).toBe(60)
    expect(png?.sha256).toHaveLength(64)
    expect(await identityMirrorToPng('not-an-image')).toBeNull()
  })

  it('exposes the code toolset (and only code file tools) plus the mirror image to the model', async () => {
    setRepoTrusted(repo, true, 'test')
    const bodies: Array<{ tools?: Array<{ function?: { name?: string } }>; messages?: Array<{ role?: string; content?: unknown }> }> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')))
      return finishStream()
    }) as typeof fetch
    const start = await agentRuntime.startTask('把 app.js 里的数字改成 2', {
      source: 'chat',
      observe: false,
      silentDone: true,
      noMemory: true,
      codeWorkspace: { root: repo, mode: 'user', authorized: true }
    })
    expect(start.error).toBeUndefined()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('runtime timeout')), 8000)
      const off = agentRuntime.onEvent((evt) => {
        if (evt['type'] === 'agent:done' && evt['taskId'] === start.taskId) {
          clearTimeout(timer)
          off()
          resolve()
        }
      })
    })
    expect(bodies.length).toBeGreaterThan(0)
    const first = bodies[0]
    const names = (first.tools ?? []).map((t) => t.function?.name).filter(Boolean)
    expect(names).toContain('code_read')
    expect(names).toContain('code_apply_patch')
    expect(names).toContain('finish')
    expect(names).not.toContain('fs_read')
    expect(names).not.toContain('shell')
    const system = (first.messages ?? []).find((m) => m.role === 'system')
    expect(typeof system?.content).toBe('string')
    expect(String(system?.content ?? '')).toContain('代码工作台模式')
    const mirrorMessage = (first.messages ?? []).find(
      (m) =>
        Array.isArray(m.content) &&
        (m.content as Array<{ type?: string; text?: string; image_url?: { url?: string } }>).some(
          (part) => part.type === 'text' && String(part.text ?? '').includes('身份镜像·仅供认识自己与同伴')
        )
    )
    expect(mirrorMessage).toBeDefined()
    const parts = mirrorMessage?.content as Array<{ type?: string; image_url?: { url?: string } }>
    const image = parts.find((part) => part.type === 'image_url')?.image_url?.url ?? ''
    expect(image.startsWith('data:image/png;base64,')).toBe(true)
    // 身份镜像消息独立于桌面观察；本任务关闭了桌面观察，仍应带上图片。
    expect(image.length).toBeGreaterThan(1000)
  })
})
