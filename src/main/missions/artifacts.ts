import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  Mission,
  MissionArtifact,
  MissionCheck,
  MissionCheckResult
} from '../../shared/mission'
import {
  ensureMissionSharedDir,
  getMission,
  missionSharedDir,
  newMissionArtifactId,
  updateMissionRecord
} from './store'

export const MAX_ARTIFACT_BYTES = 200 * 1024 * 1024
export const MAX_ARTIFACT_TEXT_CHARS = 200_000

function sanitizeName(value: string): string {
  const base = path.basename(value, path.extname(value))
  const ext = path.extname(value)
  const safeBase = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
  const safeExt = ext.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 20)
  const fallback = safeBase || 'artifact'
  return `${fallback}${safeExt}`.slice(0, 130)
}

export function isTextBuffer(buffer: Buffer): boolean {
  const limit = Math.min(buffer.length, 8192)
  for (let i = 0; i < limit; i += 1) {
    if (buffer[i] === 0) return false
  }
  return true
}

/** 只接受任务共享目录内的相对路径；拒绝绝对路径、空路径和 .. 穿越。 */
export function resolveSharedPath(missionId: string, relativePath: string): string {
  const raw = relativePath.trim()
  if (!raw) throw new Error('共享路径不能为空')
  if (path.isAbsolute(raw) || raw.startsWith('~')) {
    throw new Error('共享路径必须是相对任务共享目录的路径')
  }
  const root = missionSharedDir(missionId)
  const target = path.resolve(root, raw)
  const rel = path.relative(root, target)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('共享路径不能离开任务共享目录')
  }
  return target
}

export function resolveInsideRoot(root: string, target: string): string {
  const base = path.resolve(root)
  const resolved = path.resolve(base, target)
  const rel = path.relative(base, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('目标路径不能离开当前工作区')
  }
  return resolved
}

export function publishArtifact(input: {
  missionId: string
  sourcePath: string
  name?: string
  note?: string
  publisher: string
  subtaskId?: string
  kind?: 'file' | 'report'
}): { ok: boolean; artifact?: MissionArtifact; error?: string } {
  try {
    const mission = getMission(input.missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    if (!input.publisher) return { ok: false, error: '缺少发布者' }
    const source = path.resolve(input.sourcePath)
    const stat = fs.statSync(source)
    if (!stat.isFile()) return { ok: false, error: '只能发布普通文件，不能发布目录' }
    if (stat.size > MAX_ARTIFACT_BYTES) {
      return { ok: false, error: `文件过大（${stat.size} 字节），单个共享产物上限 ${MAX_ARTIFACT_BYTES} 字节` }
    }
    const buffer = fs.readFileSync(source)
    const logicalName = sanitizeName(input.name?.trim() || path.basename(source))
    const version = Math.max(0, ...mission.artifacts.filter((a) => a.name === logicalName).map((a) => a.version)) + 1
    const id = newMissionArtifactId()
    const safeName = sanitizeName(logicalName)
    const relativePath = path
      .join('artifacts', safeName, `v${version}`, safeName)
      .split(path.sep)
      .join('/')
    const sharedDir = ensureMissionSharedDir(input.missionId)
    const target = path.resolve(sharedDir, relativePath)
    const rel = path.relative(sharedDir, target)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, error: '产物路径无效' }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(source, target)
    const artifact: MissionArtifact = {
      id,
      name: logicalName,
      version,
      kind: input.kind === 'report' ? 'report' : 'file',
      relativePath,
      publisher: input.publisher,
      ...(input.subtaskId ? { subtaskId: input.subtaskId } : {}),
      bytes: buffer.length,
      sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
      ...(input.note?.trim() ? { note: input.note.trim().slice(0, 2000) } : {}),
      createdAt: Date.now()
    }
    const saved = updateMissionRecord(input.missionId, (m) => {
      m.artifacts.push(artifact)
      if (input.subtaskId) {
        const subtask = m.subtasks.find((s) => s.id === input.subtaskId)
        if (subtask && !subtask.artifactIds.includes(artifact.id)) subtask.artifactIds.push(artifact.id)
      }
    })
    if (!saved) return { ok: false, error: '保存产物元数据失败' }
    return { ok: true, artifact }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function latestArtifact(mission: Mission, name: string): MissionArtifact | undefined {
  return mission.artifacts
    .filter((artifact) => artifact.name === name)
    .sort((a, b) => b.version - a.version || b.createdAt - a.createdAt)[0]
}

export function findArtifact(
  mission: Mission,
  input: { artifactId?: string; name?: string; version?: number }
): MissionArtifact | undefined {
  if (input.artifactId) return mission.artifacts.find((a) => a.id === input.artifactId)
  if (!input.name) return undefined
  const matches = mission.artifacts.filter((a) => a.name === input.name)
  if (input.version !== undefined) return matches.find((a) => a.version === input.version)
  return matches.sort((a, b) => b.version - a.version)[0]
}

export function artifactAbsolutePath(missionId: string, artifact: MissionArtifact): string {
  return resolveSharedPath(missionId, artifact.relativePath)
}

export function readArtifact(
  missionId: string,
  input: { artifactId?: string; name?: string; version?: number }
): {
  ok: boolean
  artifact?: MissionArtifact
  path?: string
  text?: string
  binary?: boolean
  error?: string
} {
  try {
    const mission = getMission(missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    const artifact = findArtifact(mission, input)
    if (!artifact) return { ok: false, error: '找不到这个共享产物' }
    const absolute = artifactAbsolutePath(missionId, artifact)
    const stat = fs.statSync(absolute)
    if (!stat.isFile()) return { ok: false, artifact, path: absolute, error: '共享产物不是普通文件' }
    if (stat.size > MAX_ARTIFACT_TEXT_CHARS * 4) {
      return { ok: true, artifact, path: absolute, binary: true }
    }
    const buffer = fs.readFileSync(absolute)
    if (!isTextBuffer(buffer)) return { ok: true, artifact, path: absolute, binary: true }
    return {
      ok: true,
      artifact,
      path: absolute,
      text: buffer.toString('utf8').slice(0, MAX_ARTIFACT_TEXT_CHARS)
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function importArtifact(input: {
  missionId: string
  artifactId?: string
  name?: string
  version?: number
  workspaceRoot: string
  destination?: string
  overwrite?: boolean
}): { ok: boolean; artifact?: MissionArtifact; path?: string; error?: string } {
  try {
    const mission = getMission(input.missionId)
    if (!mission) return { ok: false, error: '协作任务不存在' }
    const artifact = findArtifact(mission, input)
    if (!artifact) return { ok: false, error: '找不到这个共享产物' }
    const source = artifactAbsolutePath(input.missionId, artifact)
    const destination = resolveInsideRoot(
      input.workspaceRoot,
      input.destination?.trim() || path.join('mission-artifacts', artifact.name)
    )
    if (!input.overwrite && fs.existsSync(destination)) {
      return { ok: false, error: `目标已存在：${destination}（需要覆盖时显式传 overwrite=true）` }
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.copyFileSync(source, destination)
    return { ok: true, artifact, path: destination }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function writeMissionReportFile(missionId: string, content: string): { relativePath: string; bytes: number } {
  const sharedDir = ensureMissionSharedDir(missionId)
  const relativePath = 'final-report.md'
  fs.writeFileSync(path.join(sharedDir, relativePath), content, 'utf8')
  return { relativePath, bytes: Buffer.byteLength(content, 'utf8') }
}

function readCheckFile(missionId: string, relativePath: string | undefined): { ok: boolean; text: string; error?: string } {
  if (!relativePath) return { ok: false, text: '', error: '检查缺少 path' }
  try {
    const absolute = resolveSharedPath(missionId, relativePath)
    const stat = fs.statSync(absolute)
    if (!stat.isFile()) return { ok: false, text: '', error: '不是普通文件' }
    if (stat.size > 20 * 1024 * 1024) return { ok: false, text: '', error: '文件过大，无法进行文本检查' }
    return { ok: true, text: fs.readFileSync(absolute, 'utf8') }
  } catch (err) {
    return { ok: false, text: '', error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 在任务共享目录 / 共享产物上执行机器验收。只读，不修改任务状态。
 * 无法解析的检查按失败处理，避免“没有检查 = 通过”的误判。
 */
export function evaluateMissionChecks(mission: Mission): MissionCheckResult[] {
  const now = Date.now()
  return mission.checks.map((check: MissionCheck) => {
    let ok = false
    let detail = ''
    if (check.type === 'artifact_exists' || check.type === 'artifact_contains') {
      const artifact = check.artifactName ? latestArtifact(mission, check.artifactName) : undefined
      if (!artifact) {
        ok = false
        detail = `找不到共享产物「${check.artifactName ?? '（未指定名称）'}」`
      } else {
        try {
          const absolute = artifactAbsolutePath(mission.id, artifact)
          if (check.type === 'artifact_exists') {
            ok = fs.statSync(absolute).isFile()
            detail = ok
              ? `共享产物「${artifact.name}」v${artifact.version} 存在`
              : `共享产物「${artifact.name}」不是普通文件`
          } else {
            const text = fs.readFileSync(absolute, 'utf8')
            const needle = check.text ?? ''
            const haystack = check.ignoreCase ? text.toLowerCase() : text
            const target = check.ignoreCase ? needle.toLowerCase() : needle
            ok = haystack.includes(target)
            detail = ok
              ? `共享产物「${artifact.name}」v${artifact.version} 包含指定文本`
              : `共享产物「${artifact.name}」v${artifact.version} 不包含指定文本`
          }
        } catch (err) {
          detail = err instanceof Error ? err.message : String(err)
        }
      }
    } else {
      const file = readCheckFile(mission.id, check.path)
      if (!file.ok) {
        if (check.type === 'file_not_exists') {
          ok = true
          detail = `共享文件「${check.path ?? ''}」不存在（符合预期）`
        } else {
          ok = false
          detail = file.error ?? '共享文件不存在'
        }
      } else if (check.type === 'file_exists') {
        ok = true
        detail = `共享文件「${check.path}」存在`
      } else if (check.type === 'file_not_exists') {
        ok = false
        detail = `共享文件「${check.path}」仍然存在`
      } else {
        const needle = check.text ?? ''
        const haystack = check.ignoreCase ? file.text.toLowerCase() : file.text
        const target = check.ignoreCase ? needle.toLowerCase() : needle
        const contains = haystack.includes(target)
        ok = check.type === 'file_contains' ? contains : !contains
        detail = `${check.path} ${contains ? '包含' : '不包含'}指定文本`
      }
    }
    return { checkId: check.id, type: check.type, ok, detail, checkedAt: now }
  })
}
