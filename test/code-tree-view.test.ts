import { describe, expect, it } from 'vitest'
import type { CodeTreeEntry } from '../src/shared/code'
import {
  hasCollapsedAncestor,
  quickOpenMatches,
  relativeTime,
  treeAncestors,
  treeDirectoryPaths,
  visibleTreeEntries
} from '../src/renderer/src/components/code/helpers'

const entries: CodeTreeEntry[] = [
  { path: 'src', name: 'src', kind: 'directory', depth: 0, changedCount: 2 },
  { path: 'src/main', name: 'main', kind: 'directory', depth: 1, changedCount: 1 },
  { path: 'src/main/app.ts', name: 'app.ts', kind: 'file', depth: 2, status: 'modified' },
  { path: 'src/renderer', name: 'renderer', kind: 'directory', depth: 1 },
  { path: 'src/renderer/tree.tsx', name: 'tree.tsx', kind: 'file', depth: 2 },
  { path: 'README.md', name: 'README.md', kind: 'file', depth: 0 }
]

describe('code file tree folding helpers', () => {
  it('computes ancestors and hides descendants of collapsed directories', () => {
    expect(treeAncestors('src/main/app.ts')).toEqual(['src', 'src/main'])
    expect(treeAncestors('README.md')).toEqual([])
    expect(hasCollapsedAncestor('src/main/app.ts', new Set(['src']))).toBe(true)
    expect(hasCollapsedAncestor('src/main/app.ts', new Set(['src/renderer']))).toBe(false)

    // 折叠 src 后只保留顶层目录；README 不受影响。
    const collapsed = visibleTreeEntries(entries, new Set(['src']))
    expect(collapsed.map((entry) => entry.path)).toEqual(['src', 'README.md'])

    // 折叠 src/main 时 src 与 src/renderer 仍可见，只藏 main 的子孙。
    const folded = visibleTreeEntries(entries, new Set(['src/main']))
    expect(folded.map((entry) => entry.path)).toEqual([
      'src',
      'src/main',
      'src/renderer',
      'src/renderer/tree.tsx',
      'README.md'
    ])
  })

  it('filters by file name or path and ignores collapse state while filtering', () => {
    const byName = visibleTreeEntries(entries, new Set(['src', 'src/main']), 'tree')
    expect(byName.map((entry) => entry.path)).toEqual(['src/renderer/tree.tsx'])
    const byPath = visibleTreeEntries(entries, new Set(['src']), 'src/main')
    expect(byPath.map((entry) => entry.path)).toEqual(['src/main/app.ts'])
    expect(visibleTreeEntries(entries, new Set(), 'nothing')).toEqual([])
  })

  it('lists directories for expand-all and formats relative time', () => {
    expect(treeDirectoryPaths(entries)).toEqual(['src', 'src/main', 'src/renderer'])
    const now = 1_800_000_000_000
    expect(relativeTime(now - 30_000, now)).toBe('刚刚')
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5 分钟前')
    expect(relativeTime(now - 3 * 60 * 60_000, now)).toBe('3 小时前')
    expect(relativeTime(now - 2 * 24 * 60 * 60_000, now)).toBe('2 天前')
  })

  it('ranks quick-open candidates by file name and path', () => {
    const files: CodeTreeEntry[] = [
      { path: 'src/app.ts', name: 'app.ts', kind: 'file', depth: 1 },
      { path: 'src/components/app-shell.tsx', name: 'app-shell.tsx', kind: 'file', depth: 2 },
      { path: 'docs/application.md', name: 'application.md', kind: 'file', depth: 1 },
      { path: 'src/removed.ts', name: 'removed.ts', kind: 'file', depth: 1, status: 'deleted' }
    ]
    expect(quickOpenMatches(files, 'app').map((entry) => entry.path)).toEqual([
      'src/app.ts',
      'src/components/app-shell.tsx',
      'docs/application.md'
    ])
    expect(quickOpenMatches(files, 'src app').map((entry) => entry.path)).toEqual([
      'src/app.ts',
      'src/components/app-shell.tsx'
    ])
    expect(quickOpenMatches(files, 'removed')).toEqual([])
    expect(quickOpenMatches(files, '')).toHaveLength(3)
  })
})
