import { clipboard } from 'electron'

export interface ClipboardSnapshot {
  items: Electron.ClipboardItem[]
  text: string
}

export async function readClipboardText(): Promise<string> {
  try {
    return (await clipboard.readText()) ?? ''
  } catch {
    return ''
  }
}

export async function snapshotClipboard(): Promise<ClipboardSnapshot> {
  let items: Electron.ClipboardItem[] = []
  try {
    items = await clipboard.read()
  } catch {
    items = []
  }
  return { items, text: await readClipboardText() }
}

export async function restoreClipboard(snap: ClipboardSnapshot): Promise<void> {
  try {
    if (snap.items.length) {
      await clipboard.write(snap.items)
      return
    }
  } catch {
    /* 回落成纯文本 */
  }
  try {
    await clipboard.writeText(snap.text)
  } catch {
    /* ignore */
  }
}

/** 等到剪贴板里出现预期的新内容；超时或没变化返回 null */
export async function waitForClipboardChange(before: string, ms: number): Promise<string | null> {
  const start = Date.now()
  while (Date.now() - start < ms) {
    const now = await readClipboardText()
    if (now && now !== before) return now
    await new Promise((r) => setTimeout(r, 40))
  }
  return null
}
