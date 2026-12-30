import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { basicSetup } from 'codemirror'
import { Annotation, EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import {
  HighlightStyle,
  StreamLanguage,
  indentUnit,
  syntaxHighlighting,
  type LanguageSupport
} from '@codemirror/language'
import { gotoLine, openSearchPanel } from '@codemirror/search'
import { tags } from '@lezer/highlight'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { rust } from '@codemirror/lang-rust'
import { go } from '@codemirror/lang-go'
import { yaml } from '@codemirror/lang-yaml'
import { xml } from '@codemirror/lang-xml'
import { sql } from '@codemirror/lang-sql'
import { cpp } from '@codemirror/lang-cpp'
import { java } from '@codemirror/lang-java'
import { php } from '@codemirror/lang-php'
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { toml } from '@codemirror/legacy-modes/mode/toml'

export interface EditorCursor {
  line: number
  column: number
  selected: number
}

export interface CodeEditorSurfaceHandle {
  openSearch: () => void
  openGotoLine: () => void
  focus: () => void
}

interface Props {
  path: string
  content: string
  readOnly: boolean
  onChange: (path: string, content: string) => void
  onSave: (path: string) => void
  onCursor?: (cursor: EditorCursor) => void
}

/** 只标记宿主同步进来的内容，避免把外部刷新当成用户输入再回写一次。 */
const externalUpdate = Annotation.define<boolean>()

interface LanguageInfo {
  label: string
  support: () => LanguageSupport | ReturnType<typeof StreamLanguage.define>
}

const LANGUAGE_BY_EXT: Record<string, LanguageInfo> = {
  js: { label: 'JavaScript', support: () => javascript() },
  mjs: { label: 'JavaScript', support: () => javascript() },
  cjs: { label: 'JavaScript', support: () => javascript() },
  jsx: { label: 'JavaScript JSX', support: () => javascript({ jsx: true }) },
  ts: { label: 'TypeScript', support: () => javascript({ typescript: true }) },
  tsx: { label: 'TypeScript JSX', support: () => javascript({ typescript: true, jsx: true }) },
  json: { label: 'JSON', support: () => json() },
  jsonc: { label: 'JSON', support: () => json() },
  css: { label: 'CSS', support: () => css() },
  scss: { label: 'SCSS', support: () => css() },
  less: { label: 'Less', support: () => css() },
  html: { label: 'HTML', support: () => html() },
  htm: { label: 'HTML', support: () => html() },
  vue: { label: 'Vue', support: () => html() },
  svelte: { label: 'Svelte', support: () => html() },
  md: { label: 'Markdown', support: () => markdown() },
  mdx: { label: 'Markdown', support: () => markdown() },
  py: { label: 'Python', support: () => python() },
  pyw: { label: 'Python', support: () => python() },
  rs: { label: 'Rust', support: () => rust() },
  go: { label: 'Go', support: () => go() },
  yml: { label: 'YAML', support: () => yaml() },
  yaml: { label: 'YAML', support: () => yaml() },
  xml: { label: 'XML', support: () => xml() },
  svg: { label: 'SVG', support: () => xml() },
  plist: { label: 'XML', support: () => xml() },
  sql: { label: 'SQL', support: () => sql() },
  c: { label: 'C', support: () => cpp() },
  h: { label: 'C', support: () => cpp() },
  cc: { label: 'C++', support: () => cpp() },
  cpp: { label: 'C++', support: () => cpp() },
  cxx: { label: 'C++', support: () => cpp() },
  hpp: { label: 'C++', support: () => cpp() },
  java: { label: 'Java', support: () => java() },
  php: { label: 'PHP', support: () => php() },
  sh: { label: 'Shell', support: () => StreamLanguage.define(shell) },
  bash: { label: 'Shell', support: () => StreamLanguage.define(shell) },
  zsh: { label: 'Shell', support: () => StreamLanguage.define(shell) },
  toml: { label: 'TOML', support: () => StreamLanguage.define(toml) }
}

function fileName(path: string): string {
  const index = path.lastIndexOf('/')
  return index >= 0 ? path.slice(index + 1) : path
}

function extensionOf(path: string): string {
  const name = fileName(path).toLowerCase()
  const index = name.lastIndexOf('.')
  return index >= 0 ? name.slice(index + 1) : ''
}

export function languageLabel(path: string): string {
  const name = fileName(path).toLowerCase()
  if (name === 'dockerfile' || name.startsWith('dockerfile.')) return 'Dockerfile'
  return LANGUAGE_BY_EXT[extensionOf(path)]?.label ?? '纯文本'
}

function languageExtension(path: string): Extension | null {
  const name = fileName(path).toLowerCase()
  if (name === 'dockerfile' || name.startsWith('dockerfile.')) {
    return StreamLanguage.define(dockerFile)
  }
  const info = LANGUAGE_BY_EXT[extensionOf(path)]
  return info ? info.support() : null
}

function editorTheme(dark: boolean): Extension {
  return EditorView.theme(
    {
      '&': {
        height: '100%',
        backgroundColor: 'var(--bg)',
        color: 'var(--text)'
      },
      '&.cm-focused': { outline: 'none' },
      '.cm-scroller': {
        fontFamily: 'var(--mono)',
        fontSize: '12.5px',
        lineHeight: '1.65',
        overflow: 'auto'
      },
      '.cm-content': {
        caretColor: 'var(--accent)',
        padding: '6px 0'
      },
      '.cm-line': { padding: '0 14px 0 8px' },
      '.cm-gutters': {
        backgroundColor: 'color-mix(in srgb, var(--panel-solid) 62%, var(--bg))',
        color: 'color-mix(in srgb, var(--muted) 65%, transparent)',
        borderRight: '1px solid var(--line)'
      },
      '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 6px' },
      '.cm-activeLineGutter': {
        backgroundColor: 'rgba(var(--fg-rgb), 0.05)',
        color: 'var(--text)'
      },
      '.cm-activeLine': { backgroundColor: 'rgba(var(--fg-rgb), 0.035)' },
      '.cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 24%, transparent) !important'
      },
      '&.cm-focused .cm-selectionBackground': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent) !important'
      },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
      '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 16%, transparent)',
        outline: '1px solid color-mix(in srgb, var(--accent) 34%, transparent)'
      },
      '.cm-nonmatchingBracket': { color: 'var(--danger-text)' },
      '.cm-foldGutter .cm-gutterElement': { color: 'var(--muted)', cursor: 'pointer' },
      '.cm-foldPlaceholder': {
        backgroundColor: 'var(--bg-soft)',
        border: '1px solid var(--line)',
        color: 'var(--muted)'
      },
      '.cm-tooltip': {
        backgroundColor: 'var(--panel-solid)',
        border: '1px solid var(--line)',
        color: 'var(--text)'
      },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 18%, transparent)',
        color: 'var(--accent-text)'
      },
      '.cm-panels': {
        backgroundColor: 'color-mix(in srgb, var(--panel-solid) 86%, var(--bg))',
        color: 'var(--text)',
        borderColor: 'var(--line)'
      },
      '.cm-panel.cm-search': {
        padding: '6px 10px',
        fontFamily: 'var(--font)',
        fontSize: '11.5px',
        borderBottom: '1px solid var(--line)'
      },
      '.cm-panel.cm-search input, .cm-panel.cm-search button': {
        fontFamily: 'inherit',
        fontSize: '11.5px'
      },
      '.cm-panel.cm-search input[type=text]': {
        height: '24px',
        padding: '0 7px',
        border: '1px solid var(--line)',
        borderRadius: '6px',
        background: 'var(--bg)',
        color: 'var(--text)',
        outline: 'none'
      },
      '.cm-panel.cm-search input[type=text]:focus': {
        borderColor: 'color-mix(in srgb, var(--accent) 46%, var(--line))'
      },
      '.cm-panel.cm-search button': {
        height: '24px',
        padding: '0 7px',
        border: '1px solid var(--line)',
        borderRadius: '6px',
        background: 'var(--bg-soft)',
        color: 'var(--text-soft)',
        cursor: 'pointer'
      },
      '.cm-panel.cm-search button:hover': { color: 'var(--text)' },
      '.cm-panel.cm-search label': { fontSize: '11px', color: 'var(--muted)' },
      '.cm-panel.cm-search .cm-searchMatch': {
        backgroundColor: 'color-mix(in srgb, var(--warn) 28%, transparent)',
        outline: '1px solid color-mix(in srgb, var(--warn) 38%, transparent)'
      },
      '.cm-panel.cm-search .cm-searchMatch.cm-searchMatch-selected': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent)',
        outline: '1px solid color-mix(in srgb, var(--accent) 60%, transparent)'
      },
      '.cm-panel.cm-gotoLine': {
        padding: '6px 10px',
        borderBottom: '1px solid var(--line)',
        fontFamily: 'var(--font)',
        fontSize: '11.5px'
      },
      '.cm-panel.cm-gotoLine input': {
        height: '24px',
        padding: '0 7px',
        border: '1px solid var(--line)',
        borderRadius: '6px',
        background: 'var(--bg)',
        color: 'var(--text)'
      },
      '.cm-panel.cm-gotoLine button': {
        height: '24px',
        padding: '0 7px',
        border: '1px solid var(--line)',
        borderRadius: '6px',
        background: 'var(--bg-soft)',
        color: 'var(--text-soft)',
        cursor: 'pointer'
      },
      '.cm-panel.cm-search .cm-button': { backgroundImage: 'none' }
    },
    { dark }
  )
}

function highlightStyle(dark: boolean): HighlightStyle {
  return HighlightStyle.define([
    { tag: tags.keyword, color: dark ? '#c792ea' : '#a626a4' },
    {
      tag: [tags.name, tags.deleted, tags.character, tags.propertyName, tags.macroName],
      color: dark ? '#82aaff' : '#4078f2'
    },
    {
      tag: [tags.function(tags.variableName), tags.labelName],
      color: dark ? '#82aaff' : '#4078f2'
    },
    {
      tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)],
      color: dark ? '#f78c6c' : '#986801'
    },
    {
      tag: [tags.definition(tags.name), tags.separator],
      color: dark ? '#d6deeb' : '#383a42'
    },
    {
      tag: [
        tags.typeName,
        tags.className,
        tags.number,
        tags.changed,
        tags.annotation,
        tags.modifier,
        tags.self,
        tags.namespace
      ],
      color: dark ? '#ffcb6b' : '#c18401'
    },
    {
      tag: [
        tags.operator,
        tags.operatorKeyword,
        tags.url,
        tags.escape,
        tags.regexp,
        tags.link,
        tags.special(tags.string)
      ],
      color: dark ? '#89ddff' : '#0184bc'
    },
    {
      tag: [tags.meta, tags.comment],
      color: dark ? '#637777' : '#a0a1a7',
      fontStyle: 'italic'
    },
    { tag: tags.strong, fontWeight: 'bold' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strikethrough, textDecoration: 'line-through' },
    {
      tag: tags.link,
      color: dark ? '#7fdbca' : '#4078f2',
      textDecoration: 'underline'
    },
    { tag: tags.heading, fontWeight: 'bold', color: dark ? '#82aaff' : '#4078f2' },
    {
      tag: [tags.atom, tags.bool, tags.special(tags.variableName)],
      color: dark ? '#f78c6c' : '#986801'
    },
    {
      tag: [tags.processingInstruction, tags.string, tags.inserted],
      color: dark ? '#c3e88d' : '#50a14f'
    },
    { tag: tags.invalid, color: '#ff5370' }
  ])
}

function savedSelectionPos(state: EditorState): { anchor: number; head: number } {
  const range = state.selection.main
  return { anchor: range.anchor, head: range.head }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export const CodeEditorSurface = forwardRef<CodeEditorSurfaceHandle, Props>(
  function CodeEditorSurface({ path, content, readOnly, onChange, onSave, onCursor }, ref) {
    const [dark, setDark] = useState(() =>
      typeof window === 'undefined' ? true : window.matchMedia('(prefers-color-scheme: dark)').matches
    )
    const hostRef = useRef<HTMLDivElement>(null)
    const viewRef = useRef<EditorView | null>(null)
    const pathRef = useRef(path)
    pathRef.current = path
    const contentRef = useRef(content)
    contentRef.current = content
    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange
    const onSaveRef = useRef(onSave)
    onSaveRef.current = onSave
    const onCursorRef = useRef(onCursor)
    onCursorRef.current = onCursor
    const viewPathRef = useRef<string | null>(null)
    const readOnlyRef = useRef(readOnly)
    readOnlyRef.current = readOnly
    const stateThemeRef = useRef(dark)
    const stateReadOnlyRef = useRef(readOnly)
    const savedSelections = useRef(new Map<string, { anchor: number; head: number }>())
    const savedScroll = useRef(new Map<string, number>())

    useEffect(() => {
      const media = window.matchMedia('(prefers-color-scheme: dark)')
      const handler = (): void => setDark(media.matches)
      media.addEventListener('change', handler)
      return () => media.removeEventListener('change', handler)
    }, [])

    const reportCursor = (state: EditorState): void => {
      const range = state.selection.main
      const line = state.doc.lineAt(range.head)
      onCursorRef.current?.({
        line: line.number,
        column: range.head - line.from + 1,
        selected: range.to - range.from
      })
    }

    const buildState = (targetPath: string, value: string, isReadOnly: boolean, isDark: boolean): EditorState => {
      const language = languageExtension(targetPath)
      const lineSeparator = value.includes('\r\n') ? '\r\n' : undefined
      return EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          ...(lineSeparator ? [EditorState.lineSeparator.of(lineSeparator)] : []),
          EditorState.tabSize.of(2),
          indentUnit.of('  '),
          EditorState.readOnly.of(isReadOnly),
          EditorView.editable.of(!isReadOnly),
          editorTheme(isDark),
          syntaxHighlighting(highlightStyle(isDark)),
          ...(language ? [language] : []),
          EditorState.phrases.of({
            Find: '查找',
            Replace: '替换',
            next: '下一个',
            previous: '上一个',
            all: '全部',
            'match case': '区分大小写',
            regexp: '正则表达式',
            'by word': '整词匹配',
            replace: '替换',
            'replace all': '全部替换',
            'Go to line': '转到行',
            go: '转到',
            'current match': '当前匹配',
            'on line': '位于行'
          }),
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                if (!isReadOnly) onSaveRef.current(pathRef.current)
                return true
              }
            },
            ...(isReadOnly ? [] : [indentWithTab])
          ]),
          EditorView.contentAttributes.of({
            'aria-label': `编辑 ${targetPath}`,
            spellcheck: 'false',
            autocapitalize: 'off',
            autocorrect: 'off'
          }),
          EditorView.updateListener.of((update) => {
            if (
              update.docChanged &&
              !update.transactions.some((transaction) => transaction.annotation(externalUpdate))
            ) {
              onChangeRef.current(pathRef.current, update.state.sliceDoc())
            }
            if (update.docChanged || update.selectionSet) reportCursor(update.state)
          })
        ]
      })
    }

    useImperativeHandle(
      ref,
      () => ({
        openSearch: () => {
          if (viewRef.current) openSearchPanel(viewRef.current)
        },
        openGotoLine: () => {
          if (viewRef.current) gotoLine(viewRef.current)
        },
        focus: () => {
          viewRef.current?.focus()
        }
      }),
      []
    )

    // 创建一次编辑器；切换文件 / 主题 / 只读状态时替换 EditorState，保留各文件的选区与滚动位置。
    useEffect(() => {
      const host = hostRef.current
      if (!host) return
      const state = buildState(pathRef.current, contentRef.current, readOnlyRef.current, dark)
      const view = new EditorView({ state, parent: host })
      viewRef.current = view
      viewPathRef.current = pathRef.current
      stateThemeRef.current = dark
      stateReadOnlyRef.current = readOnlyRef.current
      reportCursor(state)
      return () => {
        view.destroy()
        viewRef.current = null
        viewPathRef.current = null
      }
      // 只在挂载 / 卸载时创建编辑器；其余变化由下面两个 effect 同步。
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      const previousPath = viewPathRef.current
      if (
        previousPath === path &&
        stateThemeRef.current === dark &&
        stateReadOnlyRef.current === readOnly
      ) {
        return
      }
      if (previousPath) {
        savedSelections.current.set(previousPath, savedSelectionPos(view.state))
        savedScroll.current.set(previousPath, view.scrollDOM.scrollTop)
      }
      const nextState = buildState(path, contentRef.current, readOnly, dark)
      view.setState(nextState)
      viewPathRef.current = path
      stateThemeRef.current = dark
      stateReadOnlyRef.current = readOnly
      const selection = savedSelections.current.get(path)
      const max = nextState.doc.length
      if (selection) {
        view.dispatch({
          selection: {
            anchor: clamp(selection.anchor, 0, max),
            head: clamp(selection.head, 0, max)
          }
        })
      }
      view.scrollDOM.scrollTop = savedScroll.current.get(path) ?? 0
      reportCursor(view.state)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [path, readOnly, dark])

    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      if (viewPathRef.current !== path) return
      const current = view.state.sliceDoc()
      if (current === content) return
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: content },
        annotations: externalUpdate.of(true)
      })
    }, [content, path])

    return <div className="code-editor-cm" ref={hostRef} />
  }
)
