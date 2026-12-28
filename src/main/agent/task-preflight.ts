import fs from 'node:fs'
import path from 'node:path'
import type { TaskBrief, TaskPreflight } from '../../shared/agent'
import { documentService } from '../documents'
import { expandPath } from './task-policy'

const DATA_EXT = new Set(['.csv', '.tsv', '.json', '.xlsx'])
const SENSITIVE = /(^|\/)(\.env(?:\.|$)|\.ssh|id_rsa|id_ed25519|credentials|secrets?)(\/|$)/i

function pathTokens(goal: string): string[] {
  const quoted = [...goal.matchAll(/[`"'“”‘’]([^`"'“”‘’\n]+)[`"'“”‘’]/g)].map((m) => m[1] ?? '')
  const bare = goal.match(/(?:~|\/|\.{1,2}\/)?[A-Za-z0-9_\-\u4e00-\u9fff/]+\.[A-Za-z0-9]{1,8}\b/g) ?? []
  return [...new Set([...quoted, ...bare].map((s) => s.trim()).filter((s) => s && /\./.test(s)))].slice(0, 20)
}

function scriptManagerCommand(cwd: string): string {
  if (fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) return 'pnpm'
  if (fs.existsSync(path.join(cwd, 'yarn.lock'))) return 'yarn'
  if (fs.existsSync(path.join(cwd, 'bun.lockb')) || fs.existsSync(path.join(cwd, 'bun.lock'))) return 'bun'
  return 'npm'
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"'
        i++
      } else quoted = !quoted
    } else if (ch === delimiter && !quoted) {
      cells.push(cur)
      cur = ''
    } else cur += ch
  }
  cells.push(cur)
  return cells
}

async function inspectDataFile(file: string): Promise<TaskPreflight['dataSources'][number]> {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.csv' || ext === '.tsv') {
    const raw = fs.readFileSync(file, 'utf8')
    const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0)
    const delimiter = ext === '.tsv' ? '\t' : ','
    return {
      path: file,
      format: ext.slice(1),
      headers: splitCsvLine(lines[0] ?? '', delimiter).map((h) => h.trim().slice(0, 120)),
      rows: Math.max(0, lines.length - 1)
    }
  }
  if (ext === '.json') {
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) {
      const first = parsed[0]
      return {
        path: file,
        format: 'json',
        headers: first && typeof first === 'object' && !Array.isArray(first) ? Object.keys(first).slice(0, 80) : undefined,
        rows: parsed.length
      }
    }
    if (parsed && typeof parsed === 'object') {
      return {
        path: file,
        format: 'json',
        headers: Object.keys(parsed as Record<string, unknown>).slice(0, 80)
      }
    }
    return { path: file, format: 'json', headers: ['value'] }
  }
  if (ext === '.xlsx') {
    const read = await documentService.read(file, {
      includeImages: false,
      maxBlocks: 500,
      maxChars: 1000
    })
    if (!read.ok) return { path: file, format: 'xlsx', error: read.error ?? '读取失败' }
    const sheets = (read.pages ?? []).map((page) => {
      const tables = page.blocks.filter((b): b is Extract<(typeof page.blocks)[number], { type: 'table' }> => b.type === 'table')
      const rows = tables.reduce((n, block) => n + block.rows.length, 0)
      const columns = Math.max(0, ...tables.map((block) => Math.max(0, ...block.rows.map((row) => row.length))))
      return { name: page.label || String(page.index), rows, columns }
    })
    return { path: file, format: 'xlsx', sheets }
  }
  return { path: file, format: ext.replace(/^\./, '') || 'unknown', error: '暂不预读这种结构' }
}

/**
 * 打开代码/数据类 Skill 前，由宿主只读准备确定事实。
 * 这里只记录文件系统和文稿解析能证实的内容；猜测的命令不会写进来。
 */
export async function collectPreflightFacts(input: {
  workspaceRoot?: string
  goal: string
  brief?: TaskBrief
  kinds?: string[]
  lastFailure?: TaskPreflight['lastFailure']
  now?: number
}): Promise<TaskPreflight> {
  const root = path.resolve(input.workspaceRoot || process.cwd())
  const kinds = input.kinds ?? (input.brief ? [input.brief.kind] : [])
  const needsCode = kinds.includes('code') || /(代码|仓库|项目|测试|构建|依赖)/i.test(input.goal)
  const needsData = kinds.includes('data') || /(数据|CSV|Excel|XLSX|表格|指标|图表)/i.test(input.goal)
  const projectTypes: string[] = []
  const testCommands: TaskPreflight['testCommands'] = []
  const sources: string[] = []
  const warnings: string[] = []
  if (needsCode) {
    const pkgFile = path.join(root, 'package.json')
    if (fs.existsSync(pkgFile)) {
      projectTypes.push('node')
      sources.push(pkgFile)
      const runner = scriptManagerCommand(root)
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as { scripts?: Record<string, unknown> }
        for (const [name, raw] of Object.entries(pkg.scripts ?? {})) {
          if (!['test', 'build', 'lint', 'typecheck', 'check'].some((k) => name === k || name.startsWith(`${k}:`))) continue
          if (typeof raw !== 'string' || !raw.trim()) continue
          testCommands.push({ command: `${runner} run ${name}`, kind: name.split(':')[0]!, source: `${pkgFile}#scripts.${name}` })
        }
      } catch (err) {
        warnings.push(`package.json 解析失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }
    const cargo = path.join(root, 'Cargo.toml')
    if (fs.existsSync(cargo)) {
      projectTypes.push('rust')
      sources.push(cargo)
      testCommands.push({ command: 'cargo test', kind: 'test', source: cargo })
      testCommands.push({ command: 'cargo build', kind: 'build', source: cargo })
    }
    const goMod = path.join(root, 'go.mod')
    if (fs.existsSync(goMod)) {
      projectTypes.push('go')
      sources.push(goMod)
      testCommands.push({ command: 'go test ./...', kind: 'test', source: goMod })
      testCommands.push({ command: 'go build ./...', kind: 'build', source: goMod })
    }
    const pyproject = path.join(root, 'pyproject.toml')
    const requirements = path.join(root, 'requirements.txt')
    if (fs.existsSync(pyproject) || fs.existsSync(requirements)) {
      projectTypes.push('python')
      sources.push(fs.existsSync(pyproject) ? pyproject : requirements)
      if (fs.existsSync(pyproject) && /\[tool\.pytest|pytest/i.test(fs.readFileSync(pyproject, 'utf8'))) {
        testCommands.push({ command: 'python3 -m pytest', kind: 'test', source: pyproject })
      } else if (fs.existsSync(path.join(root, 'tests'))) {
        testCommands.push({ command: 'python3 -m pytest', kind: 'test', source: path.join(root, 'tests') })
      }
    }
    const makefile = path.join(root, 'Makefile')
    if (fs.existsSync(makefile)) {
      projectTypes.push('make')
      sources.push(makefile)
      const raw = fs.readFileSync(makefile, 'utf8')
      for (const target of ['test', 'build', 'lint']) {
        if (new RegExp(`^${target}\\s*:`, 'm').test(raw)) {
          testCommands.push({ command: `make ${target}`, kind: target, source: makefile })
        }
      }
    }
    if (!projectTypes.length) warnings.push('没有识别到项目类型；不要凭空猜测试或构建命令')
  }
  const dataSources: TaskPreflight['dataSources'] = []
  if (needsData) {
    const candidates: string[] = []
    const listed = [
      ...(input.brief?.inputs ?? []).map((i) => i.value),
      ...pathTokens(input.goal)
    ]
    for (const value of listed) {
      const target = expandPath(value, root)
      if (target && fs.existsSync(target) && fs.statSync(target).isFile() && DATA_EXT.has(path.extname(target).toLowerCase())) {
        candidates.push(target)
      }
    }
    if (!candidates.length) {
      for (const depth of [0, 1]) {
        let entries: fs.Dirent[] = []
        try {
          const dir = depth === 0 ? root : path.join(root, 'data')
          entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
          continue
        }
        for (const entry of entries.slice(0, 300)) {
          if (!entry.isFile()) continue
          if (!DATA_EXT.has(path.extname(entry.name).toLowerCase())) continue
          candidates.push(path.join(depth === 0 ? root : path.join(root, 'data'), entry.name))
        }
        if (candidates.length) break
      }
    }
    for (const file of [...new Set(candidates)].slice(0, 10)) {
      const real = fs.realpathSync(file)
      if (SENSITIVE.test(real)) continue
      try {
        if (fs.statSync(real).size > 50 * 1024 * 1024) {
          warnings.push(`数据文件超过 50MB，未预读结构：${real}`)
          continue
        }
        dataSources.push(await inspectDataFile(real))
        sources.push(real)
      } catch (err) {
        dataSources.push({ path: real, format: path.extname(real).slice(1), error: err instanceof Error ? err.message : String(err) })
      }
    }
    if (!dataSources.length) warnings.push('没有找到可预读的数据文件；先确认输入路径，不要猜测列名或口径')
  }
  return {
    collectedAt: input.now ?? Date.now(),
    projectRoot: root,
    projectTypes,
    testCommands,
    dataSources,
    ...(input.lastFailure ? { lastFailure: input.lastFailure } : {}),
    sources,
    warnings
  }
}

export function formatPreflightFacts(preflight: TaskPreflight | undefined): string {
  if (!preflight) return ''
  const lines = [
    '# 宿主预检事实（只读、带来源；不是模型猜测）',
    `工作区：${preflight.projectRoot}`,
    `项目类型：${preflight.projectTypes.length ? preflight.projectTypes.join('、') : '未识别'}`
  ]
  if (preflight.testCommands.length) {
    lines.push(
      '可用的测试/构建命令：\n' +
        preflight.testCommands.map((c) => `- ${c.command}（${c.kind}；来源：${c.source}）`).join('\n')
    )
  } else {
    lines.push('可用的测试/构建命令：未查到。不要声称运行过测试；需要时先说明未知并询问或读取项目文档。')
  }
  for (const ds of preflight.dataSources) {
    if (ds.error) {
      lines.push(`数据文件 ${ds.path}：结构读取失败（${ds.error}）`)
      continue
    }
    if (ds.sheets?.length) {
      lines.push(
        `数据文件 ${ds.path}（${ds.format}）：` +
          ds.sheets.map((s) => `工作表 ${s.name} ${s.rows} 行 × ${s.columns} 列`).join('；')
      )
    } else {
      lines.push(
        `数据文件 ${ds.path}（${ds.format}）：${ds.rows !== undefined ? `${ds.rows} 行；` : ''}` +
          `列：${(ds.headers ?? []).join('、') || '未读到'}`
      )
    }
  }
  if (preflight.lastFailure) {
    lines.push(`上次失败证据（可能来自旧任务，不可当作当前事实）：${preflight.lastFailure.summary.slice(0, 500)}`)
  }
  if (preflight.warnings.length) lines.push(`预检未知项：${preflight.warnings.join('；')}`)
  lines.push('这些事实只帮助选择方法；执行前仍要按当前任务权限读取真实文件和状态。')
  return lines.join('\n')
}
