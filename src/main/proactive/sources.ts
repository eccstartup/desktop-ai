import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import crypto from 'node:crypto'
import type { WatchTrigger } from '../../shared/agent'

const execFileAsync = promisify(execFile)

export interface CalendarEventItem {
  id: string
  calendar: string
  title: string
  startAt: number
  endAt: number
  modifiedAt: number
  location?: string
}

export interface MailMessageItem {
  id: string
  mailbox: string
  account?: string
  subject: string
  sender: string
  receivedAt: number
  conversationId?: string
  snippet?: string
}

export function sourceVersion(item: CalendarEventItem): string {
  return crypto
    .createHash('sha1')
    .update(
      `${item.id}|${item.title}|${item.startAt}|${item.endAt}|${item.modifiedAt}|${item.location ?? ''}`
    )
    .digest('hex')
}

const CALENDAR_SCRIPT = `
ObjC.import('Foundation')
function run(argv) {
  const app = Application('Calendar')
  const since = Number(argv[0] || 0)
  const until = Number(argv[1] || 0)
  const name = String(argv[2] || '')
  const out = []
  try {
    const cals = app.calendars()
    for (let i = 0; i < cals.length; i++) {
      const cal = cals[i]
      let calName = ''
      try { calName = String(cal.name()) } catch (e) { continue }
      if (name && calName !== name) continue
      let events = []
      try {
        events = cal.events.whose({
          startDate: { _greaterThan: new Date(since), _lessThan: new Date(until) }
        })()
      } catch (e) {
        try { events = cal.events.whose({ modificationDate: { _greaterThan: new Date(since) } })() } catch (e2) { events = [] }
      }
      for (let j = 0; j < events.length; j++) {
        const ev = events[j]
        let modified = 0
        try { modified = new Date(ev.modificationDate()).getTime() } catch (e) {}
        let startAt = 0
        let endAt = 0
        try { startAt = new Date(ev.startDate()).getTime() } catch (e) {}
        try { endAt = new Date(ev.endDate()).getTime() } catch (e) {}
        if (!modified) modified = startAt
        let uid = ''
        try { uid = String(ev.uid()) } catch (e) { uid = String(calName) + ':' + String(startAt) + ':' + String(j) }
        let title = ''
        try { title = String(ev.summary()) } catch (e) {}
        let location = ''
        try { location = String(ev.location() || '') } catch (e) {}
        out.push({ id: uid, calendar: calName, title, startAt, endAt, modifiedAt: modified, location })
      }
    }
    out.sort(function (a, b) { return b.startAt - a.startAt })
    return JSON.stringify({ ok: true, items: out.slice(0, 300) })
  } catch (err) {
    return JSON.stringify({ ok: false, error: String(err) })
  }
}
run()
`

const MAIL_SCRIPT = `
ObjC.import('Foundation')
function run(argv) {
  const since = Number(argv[0] || 0)
  const mailboxFilter = String(argv[1] || '')
  const out = []
  try {
    const mail = Application('Mail')
    let running = true
    try { running = !!mail.running() } catch (e) { running = true }
    if (!running) return JSON.stringify({ ok: true, items: [] })
    const accounts = mail.accounts()
    for (let ai = 0; ai < accounts.length; ai++) {
      const account = accounts[ai]
      let accountName = ''
      try { accountName = String(account.name()) } catch (e) {}
      let boxes = []
      try { boxes = account.mailboxes() } catch (e) { boxes = [] }
      for (let bi = 0; bi < boxes.length; bi++) {
        const box = boxes[bi]
        let boxName = ''
        try { boxName = String(box.name()) } catch (e) {}
        if (mailboxFilter && boxName !== mailboxFilter) continue
        let msgs = []
        try {
          msgs = box.messages.whose({ dateReceived: { _greaterThan: new Date(since) } })()
        } catch (e) { msgs = [] }
        for (let mi = 0; mi < msgs.length && out.length < 200; mi++) {
          const msg = msgs[mi]
          let id = ''
          try { id = String(msg.messageId()) } catch (e) { try { id = String(msg.id()) } catch (e2) {} }
          let subject = ''
          try { subject = String(msg.subject()) } catch (e) {}
          let sender = ''
          try { sender = String(msg.sender()) } catch (e) {}
          let receivedAt = 0
          try { receivedAt = new Date(msg.dateReceived()).getTime() } catch (e) {}
          let conversationId = ''
          try { conversationId = String(msg.conversationId() || '') } catch (e) {}
          let snippet = ''
          try { snippet = String(msg.content()).replace(/\\s+/g, ' ').slice(0, 300) } catch (e) {}
          out.push({ id, mailbox: boxName, account: accountName, subject, sender, receivedAt, conversationId, snippet })
        }
      }
    }
    out.sort(function (a, b) { return b.receivedAt - a.receivedAt })
    return JSON.stringify({ ok: true, items: out.slice(0, 200) })
  } catch (err) {
    return JSON.stringify({ ok: false, error: String(err) })
  }
}
run()
`

async function runJxa(script: string, args: string[], timeout = 15_000): Promise<unknown> {
  if (process.platform !== 'darwin') throw new Error('这个原生来源只支持 macOS')
  const { stdout } = await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args], {
    timeout,
    maxBuffer: 8 * 1024 * 1024
  })
  const text = stdout.trim()
  let parsed: { ok?: boolean; error?: string; items?: unknown }
  try {
    parsed = JSON.parse(text) as { ok?: boolean; error?: string; items?: unknown }
  } catch {
    throw new Error('系统来源返回了无法解析的内容')
  }
  if (!parsed.ok) throw new Error(parsed.error || '系统来源读取失败')
  return parsed.items
}

export async function fetchCalendarEvents(
  trigger: Extract<WatchTrigger, { type: 'calendar' }>,
  since: number,
  until: number
): Promise<CalendarEventItem[]> {
  const items = (await runJxa(CALENDAR_SCRIPT, [String(since), String(until), trigger.calendar ?? ''])) as CalendarEventItem[]
  return Array.isArray(items)
    ? items
        .map((x) => ({
          id: String(x.id ?? ''),
          calendar: String(x.calendar ?? ''),
          title: String(x.title ?? ''),
          startAt: Number(x.startAt) || 0,
          endAt: Number(x.endAt) || 0,
          modifiedAt: Number(x.modifiedAt) || 0,
          location: x.location ? String(x.location) : undefined
        }))
        .filter((x) => x.id && x.startAt)
    : []
}

export function normalizeMailItems(
  items: unknown,
  trigger: Extract<WatchTrigger, { type: 'mail' }>
): MailMessageItem[] {
  if (!Array.isArray(items)) return []
  const from = trigger.fromContains?.trim().toLowerCase()
  const subject = trigger.subjectContains?.trim().toLowerCase()
  return (items as MailMessageItem[])
    .map((x) => ({
      id: String(x.id ?? ''),
      mailbox: String(x.mailbox ?? ''),
      account: x.account ? String(x.account) : undefined,
      subject: String(x.subject ?? ''),
      sender: String(x.sender ?? ''),
      receivedAt: Number(x.receivedAt) || 0,
      conversationId: x.conversationId ? String(x.conversationId) : undefined,
      snippet: x.snippet ? String(x.snippet) : undefined
    }))
    .filter((x) => x.id && x.receivedAt)
    .filter((x) => (from ? x.sender.toLowerCase().includes(from) : true))
    .filter((x) => (subject ? x.subject.toLowerCase().includes(subject) : true))
}

export async function fetchMailMessages(
  trigger: Extract<WatchTrigger, { type: 'mail' }>,
  since: number
): Promise<MailMessageItem[]> {
  const items = (await runJxa(MAIL_SCRIPT, [String(since), trigger.mailbox ?? ''])) as MailMessageItem[]
  return normalizeMailItems(items, trigger)
}

/** 供测试和诊断：判断事件版本变化 */
export function changedCalendarEvents(
  previous: Record<string, string>,
  items: CalendarEventItem[]
): { changed: CalendarEventItem[]; versions: Record<string, string> } {
  const versions: Record<string, string> = { ...previous }
  const changed: CalendarEventItem[] = []
  for (const item of items) {
    const version = sourceVersion(item)
    if (previous[item.id] === version) continue
    changed.push(item)
    versions[item.id] = version
  }
  return { changed, versions }
}
