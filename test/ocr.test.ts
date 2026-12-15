import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { ocrFile } from '../src/main/ocr'

describe('system OCR fallback', () => {
  it.skipIf(process.platform !== 'darwin')('recognizes text from a screenshot via Vision', async () => {
    const file = path.join(process.cwd(), 'docs/screenshots/panel.png')
    const res = await ocrFile(file)
    expect(res.ok).toBe(true)
    expect(res.text.length).toBeGreaterThan(10)
    expect(res.text).toContain('知了')
  }, 30000)
})
