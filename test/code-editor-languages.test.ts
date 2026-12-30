import { describe, expect, it } from 'vitest'
import { languageLabel } from '../src/renderer/src/components/code/CodeEditorSurface'

describe('code editor language detection', () => {
  it('labels common source files for the editor status bar', () => {
    expect(languageLabel('src/app.ts')).toBe('TypeScript')
    expect(languageLabel('src/App.tsx')).toBe('TypeScript JSX')
    expect(languageLabel('src/legacy.js')).toBe('JavaScript')
    expect(languageLabel('package.json')).toBe('JSON')
    expect(languageLabel('styles/theme.scss')).toBe('SCSS')
    expect(languageLabel('src/main.rs')).toBe('Rust')
    expect(languageLabel('scripts/run.sh')).toBe('Shell')
    expect(languageLabel('Dockerfile')).toBe('Dockerfile')
    expect(languageLabel('docs/notes.unknown')).toBe('纯文本')
  })
})
