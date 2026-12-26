import crypto from 'node:crypto'
import type {
  ChannelConfig,
  ChannelDeliver,
  InboundMessage,
  OutboundMessage,
  PendingPrompt
} from '../../shared/agent'
import { SAVE_SKILL_TOOL } from '../../shared/agent'
import type { Turn } from '../../shared/types'
import type { ChannelAdapter, ChannelStatus } from './adapter'
import { TelegramAdapter } from './telegram'
import { FeishuAdapter } from './feishu'
import { agentRuntime } from '../agent/runtime'
import { redactText } from '../agent/audit'
import { notificationManager } from '../proactive/notify'
import { watchManager } from '../proactive/watches'
import { getSettings, readDataJson, readSecretMap, writeDataJson, writeSecretMap } from '../store'
import { emitAll } from '../windows'

interface ChannelState {
  offsets?: Record<string, number>
  processed?: Record<string, string[]>
  pairCodes?: Record<string, { code: string; expiresAt: number }>
  prompts?: Record<
    string,
    PendingPrompt & {
      chatIds?: string[]
      channelId?: string
      chatId?: string
      taskId?: string
      questionId?: string
      callId?: string
    }
  >
  sessions?: Record<string, string>
  history?: Record<string, Turn[]>
  chatTasks?: Record<string, string>
  taskChat?: Record<string, {
    channelId: string
    chatId: string
    conversation?: { sessionId: string; prompt: string }
  }>
  meta?: Record<string, { username?: string }>
}

const MAX_HISTORY_MESSAGES = 8
const MAX_HISTORY_CHARS = 1500

interface ChannelView extends ChannelConfig {
  status: ChannelStatus
  hasCredential: boolean
  meta?: { username?: string }
}

function emptyState(): ChannelState {
  return { offsets: {}, processed: {}, pairCodes: {}, prompts: {}, sessions: {}, chatTasks: {}, taskChat: {} }
}

function normalize(config: Partial<ChannelConfig>): ChannelConfig {
  const deliver: ChannelDeliver = {
    watch: config.deliver?.watch ?? true,
    task: config.deliver?.task ?? true,
    budget: config.deliver?.budget ?? true,
    ask: config.deliver?.ask ?? true
  }
  return {
    id: origin(config.id),
    enabled: config.enabled ?? true,
    pairedChats: Array.isArray(config.pairedChats) ? config.pairedChats.map(String) : [],
    deliver,
    tokenRef: config.tokenRef,
    readOnlyRemote: config.readOnlyRemote ?? false
  }
}

function origin(id: string | undefined): string {
  return id || 'telegram'
}

function splitText(text: string, limit: number): string[] {
  const out: string[] = []
  let rest = text || ''
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit)
    if (cut < limit * 0.5) cut = limit
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n/, '')
  }
  if (rest) out.push(rest)
  return out.length ? out : ['']
}

export class ChannelManager {
  private adapters = new Map<string, ChannelAdapter>()
  private statuses = new Map<string, ChannelStatus>()
  private started = false
  private unsubs: Array<() => void> = []
  private promptSeq = 0

  private state(): ChannelState {
    return { ...emptyState(), ...readDataJson<ChannelState>('channel-state.json', {}) }
  }

  private saveState(s: ChannelState): void {
    writeDataJson('channel-state.json', s)
  }

  private configs(): ChannelConfig[] {
    const raw = readDataJson<{ channels?: Array<Partial<ChannelConfig>> }>('channels.json', { channels: [] })
    return (raw.channels ?? []).map(normalize)
  }

  private saveConfigs(list: ChannelConfig[]): void {
    writeDataJson('channels.json', { channels: list })
  }

  list(): ChannelView[] {
    const meta = this.state().meta ?? {}
    return this.configs().map((c) => ({
      ...c,
      status: this.statuses.get(c.id) ?? { state: c.enabled ? 'connecting' : 'error' },
      hasCredential: this.hasCredential(c.id),
      meta: meta[c.id]
    }))
  }

  private secrets(): Record<string, string> {
    return readSecretMap('channels-secrets.bin')
  }

  private hasCredential(id: string): boolean {
    const s = this.secrets()
    if (id.startsWith('telegram')) return Boolean(s[`${id}_token`] ?? s['telegram_token'] ?? s['telegram_bot_token'])
    if (id.startsWith('feishu')) {
      return Boolean((s[`${id}_app_id`] ?? s['feishu_app_id']) && (s[`${id}_app_secret`] ?? s['feishu_app_secret']))
    }
    return Boolean(s[`${id}_token`])
  }

  setSecrets(id: string, patch: Record<string, string>): { ok: boolean; error?: string } {
    const cur = this.secrets()
    for (const [k, v] of Object.entries(patch)) {
      const key = `${id}_${k}`
      if (v) cur[key] = v.trim()
      else delete cur[key]
    }
    writeSecretMap('channels-secrets.bin', cur)
    const config = this.configs().find((c) => c.id === id)
    if (config?.enabled) this.restart(id)
    return { ok: true }
  }

  upsert(input: Partial<ChannelConfig> & { id: string }): { ok: boolean; channel?: ChannelConfig; error?: string } {
    if (!input.id.trim()) return { ok: false, error: '渠道 id 不能为空' }
    const list = this.configs()
    const existing = list.find((c) => c.id === input.id)
    const next = normalize({ ...existing, ...input })
    const out = existing ? list.map((c) => (c.id === next.id ? next : c)) : [...list, next]
    this.saveConfigs(out)
    this.restart(next.id)
    return { ok: true, channel: next }
  }

  delete(id: string): { ok: boolean } {
    void this.disconnectChannel(id)
    const configs = this.configs()
    this.saveConfigs(configs.filter((c) => c.id !== id))
    const state = this.state()
    for (const chatId of configs.find((c) => c.id === id)?.pairedChats ?? []) {
      const key = this.key(id, chatId)
      delete state.sessions?.[key]
      delete state.history?.[key]
      delete state.chatTasks?.[key]
    }
    for (const t of Object.keys(state.taskChat ?? {})) {
      if (state.taskChat?.[t]?.channelId === id) delete state.taskChat[t]
    }
    const secrets = this.secrets()
    for (const k of Object.keys(secrets)) if (k.startsWith(`${id}_`)) delete secrets[k]
    writeSecretMap('channels-secrets.bin', secrets)
    this.saveState(state)
    return { ok: true }
  }

  setEnabled(id: string, enabled: boolean): { ok: boolean } {
    this.saveConfigs(this.configs().map((c) => (c.id === id ? { ...c, enabled } : c)))
    this.restart(id)
    return { ok: true }
  }

  generatePairCode(id: string): { ok: boolean; code?: string; expiresAt?: number; link?: string; error?: string } {
    const conf = this.configs().find((c) => c.id === id)
    if (!conf) return { ok: false, error: '渠道不存在' }
    if (!this.hasCredential(id)) return { ok: false, error: '还没有填写该渠道的凭据' }
    // 8 位数字，降低配对码被穷举的风险
    const code = String(crypto.randomInt(10_000_000, 100_000_000))
    const expiresAt = Date.now() + 5 * 60_000
    const state = this.state()
    state.pairCodes = state.pairCodes ?? {}
    state.pairCodes[id] = { code, expiresAt }
    this.saveState(state)
    let link: string | undefined
    if (id.startsWith('telegram')) {
      const username = this.state().meta?.[id]?.username
      if (username) link = `https://t.me/${username}?start=pair_${code}`
    }
    return { ok: true, code, expiresAt, link }
  }

  private makeAdapter(config: ChannelConfig): ChannelAdapter | null {
    const secrets = this.secrets()
    const state = this.state()
    if (config.id.startsWith('telegram')) {
      const token = secrets[`${config.id}_token`] ?? secrets['telegram_token'] ?? secrets['telegram_bot_token']
      if (!token) return null
      return new TelegramAdapter({
        token,
        channelId: config.id,
        loadOffset: () => state.offsets?.[config.id] ?? 0,
        saveOffset: (offset) => {
          const s = this.state()
          s.offsets = { ...(s.offsets ?? {}), [config.id]: offset }
          this.saveState(s)
        }
      })
    }
    if (config.id.startsWith('feishu')) {
      const appId = secrets[`${config.id}_app_id`] ?? secrets['feishu_app_id']
      const appSecret = secrets[`${config.id}_app_secret`] ?? secrets['feishu_app_secret']
      if (!appId || !appSecret) return null
      return new FeishuAdapter({ appId, appSecret, channelId: config.id })
    }
    return null
  }

  async testChannel(id: string): Promise<{ ok: boolean; detail?: string; username?: string; error?: string }> {
    const config = this.configs().find((c) => c.id === id)
    if (!config) return { ok: false, error: '渠道不存在' }
    const adapter = this.makeAdapter(config)
    if (!adapter) return { ok: false, error: '缺少 Token / App Secret' }
    if (!adapter.test) return { ok: false, error: '该渠道不支持测试' }
    try {
      const r = await adapter.test()
      if (r.ok && id.startsWith('telegram') && r.username) {
        const state = this.state()
        state.meta = state.meta ?? {}
        state.meta[id] = { ...(state.meta[id] ?? {}), username: r.username }
        this.saveState(state)
      }
      return r
    } finally {
      try {
        await adapter.disconnect()
      } catch {
        /* ignore */
      }
    }
  }

  private restart(id: string): void {
    void this.disconnectChannel(id)
    void this.connectChannel(id).catch(() => undefined)
  }

  private async disconnectChannel(id: string): Promise<void> {
    const adapter = this.adapters.get(id)
    this.adapters.delete(id)
    this.statuses.delete(id)
    await adapter?.disconnect().catch(() => undefined)
  }

  private async connectChannel(id: string): Promise<void> {
    if (!this.started || !getSettings().im.enabled || this.adapters.has(id)) return
    const config = this.configs().find((c) => c.id === id)
    if (!config || !config.enabled) return
    const adapter = this.makeAdapter(config)
    if (!adapter) {
      this.setStatus(id, { state: 'error', error: '未配置凭据' })
      return
    }
    adapter.onMessage((msg) => {
      if (this.adapters.get(id) === adapter) void this.handleInbound(msg)
    })
    adapter.onStatus((st) => {
      if (this.adapters.get(id) === adapter) this.setStatus(id, st)
    })
    this.adapters.set(id, adapter)
    this.setStatus(id, { state: 'connecting' })
    try {
      await adapter.connect()
    } catch (err) {
      if (this.adapters.get(id) !== adapter) return
      this.setStatus(id, {
        state: 'error',
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  private setStatus(id: string, st: ChannelStatus): void {
    this.statuses.set(id, st)
    try {
      emitAll({ type: 'channel:status', channelId: id, state: st.state, error: st.error })
    } catch {
      /* ignore */
    }
  }

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    this.unsubs.push(
      agentRuntime.onEvent((evt) => this.onAgentEvent(evt)),
      notificationManager.onNotification((n, queued) => {
        if (!queued) void this.routeNotification(n)
      })
    )
    await this.refreshConnections()
  }

  async refreshConnections(): Promise<void> {
    if (!this.started) return
    if (!getSettings().im.enabled) {
      this.statuses.clear()
      await Promise.all([...this.adapters.keys()].map((id) => this.disconnectChannel(id)))
      return
    }
    await Promise.all(this.configs().filter((c) => c.enabled).map((c) => this.connectChannel(c.id)))
  }

  async stop(): Promise<void> {
    this.started = false
    for (const u of this.unsubs) u()
    this.unsubs = []
    await Promise.all([...this.adapters.keys()].map((id) => this.disconnectChannel(id)))
  }

  private key(channelId: string, chatId: string): string {
    return `${channelId}:${chatId}`
  }

  private isRemoteReadOnly(channelId: string): boolean {
    const config = this.configs().find((c) => c.id === channelId)
    return getSettings().im.remoteReadOnly || config?.readOnlyRemote === true
  }

  /** 任务来自某个聊天时，提问/确认只发给这个聊天；本地任务仍按渠道设置广播 */
  private promptOwner(taskId: string): { channelId: string; chatId: string } | undefined {
    return this.state().taskChat?.[taskId]
  }

  private promptOwnedByChat(
    prompt: { channelId?: string; chatId?: string },
    msg: InboundMessage
  ): boolean {
    return !prompt.channelId || (prompt.channelId === msg.channelId && prompt.chatId === msg.chatId)
  }

  private sendPrompt(
    owner: { channelId: string; chatId: string } | undefined,
    kind: 'watch' | 'task' | 'budget' | 'ask',
    message: OutboundMessage
  ): void {
    if (owner) void this.sendToChannel(owner.channelId, owner.chatId, message)
    else this.broadcast(kind, message)
  }

  private deliverEnabled(config: ChannelConfig, kind: 'watch' | 'task' | 'budget' | 'ask'): boolean {
    return config.deliver[kind] !== false
  }

  private async send(adapter: ChannelAdapter, chatId: string, message: OutboundMessage): Promise<void> {
    const chunks = splitText(message.text, adapter.id.startsWith('feishu') ? 3800 : 3900)
    for (let i = 0; i < chunks.length; i++) {
      const part: OutboundMessage = {
        ...message,
        text: chunks[i],
        images: i === 0 ? message.images : undefined,
        actions: i === chunks.length - 1 ? message.actions : undefined
      }
      if (!part.text && !part.images?.length) continue
      await adapter.send(chatId, part)
    }
  }

  private async sendToChannel(
    channelId: string,
    chatId: string,
    message: OutboundMessage
  ): Promise<boolean> {
    if (!getSettings().im.enabled) return false
    const adapter = this.adapters.get(channelId)
    if (!adapter) return false
    try {
      await this.send(adapter, chatId, message)
      return true
    } catch (err) {
      if (this.adapters.get(channelId) === adapter) {
        this.setStatus(channelId, {
          state: 'error',
          error: err instanceof Error ? err.message : String(err)
        })
      }
      return false
    }
  }

  private broadcast(
    kind: 'watch' | 'task' | 'budget' | 'ask',
    message: OutboundMessage
  ): void {
    for (const config of this.configs()) {
      if (!config.enabled || !this.deliverEnabled(config, kind)) continue
      for (const chatId of config.pairedChats) {
        void this.sendToChannel(config.id, chatId, message)
      }
    }
  }

  /** 向所有已配对聊天发送一条本地系统通告（例如跨设备接管通知） */
  broadcastText(text: string): void {
    if (!text.trim() || !getSettings().im.enabled) return
    this.broadcast('task', { text })
  }

  private async routeNotification(n: {
    title: string
    summary?: string
    reason?: string
    kind?: string
    silent?: boolean
  }): Promise<void> {
    if (n.silent) return
    const kind: 'watch' | 'task' | 'budget' | 'ask' =
      n.kind === 'watch' ? 'watch' : n.kind === 'budget' ? 'budget' : n.kind === 'ask' ? 'ask' : 'task'
    // 提问/确认已经通过 agent:ask / agent:confirm-request 的 IM 交互卡片发送，避免重复打扰
    if (kind === 'ask') return
    if (!getSettings().im.enabled) return
    const text = `${n.title}${n.summary ? `\n${n.summary}` : ''}${n.reason ? `\n为什么提醒：${n.reason}` : ''}`
    this.broadcast(kind, { text })
  }

  private onAgentEvent(evt: Record<string, unknown>): void {
    const type = String(evt['type'] ?? '')
    if (type === 'agent:ask') {
      const request = evt['request'] as {
        questionId: string
        taskId: string
        question: string
        options?: string[]
      }
      if (!request) return
      const taskId = String(evt['taskId'] ?? request.taskId)
      const promptId = `p${++this.promptSeq}`
      const owner = this.promptOwner(taskId)
      const state = this.state()
      state.prompts = state.prompts ?? {}
      state.prompts[promptId] = {
        id: promptId,
        kind: 'ask',
        taskId,
        channelId: owner?.channelId,
        chatId: owner?.chatId,
        text: request.question,
        options: request.options?.map((o, i) => ({ id: String(i), label: o })),
        createdAt: Date.now(),
        questionId: request.questionId
      }
      this.saveState(state)
      const actions = (request.options ?? []).map((o, i) => ({
        id: `prompt:${promptId}:opt:${i}`,
        label: o.slice(0, 30)
      }))
      this.sendPrompt(owner, 'ask', {
        text: `知了想问你：${request.question}${
          request.options?.length ? `\n选项：\n${request.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}` : ''
        }\n也可以回复：/answer ${promptId} 你的回答`,
        actions
      })
      return
    }
    if (type === 'agent:budget-exceeded') {
      const taskId = String(evt['taskId'] ?? '')
      const kind = String(evt['kind'] ?? '')
      const used = Number(evt['used'] ?? 0)
      const limit = Number(evt['limit'] ?? 0)
      if (!taskId) return
      const promptId = `p${++this.promptSeq}`
      const owner = this.promptOwner(taskId)
      const state = this.state()
      state.prompts = state.prompts ?? {}
      state.prompts[promptId] = {
        id: promptId,
        kind: 'budget',
        taskId,
        channelId: owner?.channelId,
        chatId: owner?.chatId,
        text: `预算达到上限（${kind}）：已用 ${used} / 上限 ${limit}`,
        createdAt: Date.now(),
        options: [
          { id: 'continue', label: '继续' },
          { id: 'stop', label: '停止' }
        ]
      }
      this.saveState(state)
      this.sendPrompt(owner, 'budget', {
        text: `任务遇到预算上限（${kind}）：已用 ${used} / 上限 ${limit}。\n回复 /continue ${promptId} 继续，或 /stop ${taskId} 停止；也可直接点按钮。`,
        actions: [
          { id: `prompt:${promptId}:budget:continue`, label: '继续' },
          { id: `prompt:${promptId}:budget:stop`, label: '停止' }
        ]
      })
      return
    }
    if (type === 'agent:confirm-request') {
      const request = evt['request'] as {
        callId: string
        taskId: string
        tool: string
        title?: string
        risk?: string
        args?: unknown
      }
      if (!request || request.tool === SAVE_SKILL_TOOL) return
      const promptId = `p${++this.promptSeq}`
      const owner = this.promptOwner(request.taskId)
      const state = this.state()
      state.prompts = state.prompts ?? {}
      state.prompts[promptId] = {
        id: promptId,
        kind: 'confirm',
        taskId: request.taskId,
        channelId: owner?.channelId,
        chatId: owner?.chatId,
        text: `请求确认：${request.title ?? request.tool}`,
        createdAt: Date.now(),
        callId: request.callId,
        options: [
          { id: 'allow', label: '允许' },
          { id: 'deny', label: '拒绝' }
        ]
      }
      this.saveState(state)
      this.sendPrompt(owner, 'ask', {
        text: `需要你确认：${request.title ?? request.tool}（${request.risk ?? ''}）\n参数：${JSON.stringify(request.args ?? {}).slice(0, 500)}\n回复 /allow ${request.callId} 或 /deny ${request.callId}`,
        actions: [
          { id: `prompt:${promptId}:confirm:allow`, label: '允许' },
          { id: `prompt:${promptId}:confirm:deny`, label: '拒绝' }
        ]
      })
      return
    }
    if (type === 'agent:done') {
      const taskId = String(evt['taskId'] ?? '')
      if (!taskId) return
      const state = this.state()
      const chat = state.taskChat?.[taskId]
      if (!chat) return
      delete state.taskChat?.[taskId]
      for (const [pid, prompt] of Object.entries(state.prompts ?? {})) {
        if (prompt.taskId === taskId) delete state.prompts?.[pid]
      }
      const key = this.key(chat.channelId, chat.chatId)
      if (state.chatTasks?.[key] === taskId) delete state.chatTasks[key]
      const status = String(evt['status'] ?? 'done')
      const summary = String(evt['summary'] ?? '')
      const conversation = chat.conversation
      if (status === 'done' && summary.trim() && conversation && conversation.sessionId === state.sessions?.[key]) {
        state.history ??= {}
        const turns: Turn[] = [
          ...(state.history[key] ?? []),
          { role: 'user', text: conversation.prompt },
          { role: 'assistant', text: redactText(summary).slice(0, MAX_HISTORY_CHARS) }
        ]
        state.history[key] = turns.slice(-MAX_HISTORY_MESSAGES)
      }
      this.saveState(state)
      const body =
        status === 'done'
          ? summary
          : status === 'failed'
            ? `任务失败：${summary}`
            : status === 'stopped'
              ? `任务已停止${summary ? `：${summary}` : ''}`
              : summary
      const sources = (evt['sources'] as Array<{ id: number; title: string; url: string }> | undefined) ?? []
      const srcText = sources.length
        ? `\n\n来源：\n${sources.map((s) => `[${s.id}] ${s.title} ${s.url}`).join('\n')}`
        : ''
      const images = (Array.isArray(evt['images']) ? (evt['images'] as unknown[]) : [])
        .filter((img): img is string => typeof img === 'string' && img.startsWith('data:image/'))
        .slice(0, 4)
      void this.sendToChannel(chat.channelId, chat.chatId, {
        text: `${body || '任务结束'}${srcText}`,
        images: images.length ? images : undefined
      })
    }
  }

  /** 供测试 / 其它渠道注入入站消息（生产路径由 adapter.onMessage 调用） */
  async dispatchInbound(msg: InboundMessage): Promise<void> {
    await this.handleInbound(msg)
  }

  private async handleInbound(msg: InboundMessage): Promise<void> {
    if (!getSettings().im.enabled) return
    const config = this.configs().find((c) => c.id === msg.channelId)
    if (!config || !config.enabled) return
    const state = this.state()
    state.processed = state.processed ?? {}
    const processed = state.processed[msg.channelId] ?? []
    if (processed.includes(msg.messageId)) return
    processed.push(msg.messageId)
    if (processed.length > 500) processed.splice(0, processed.length - 500)
    state.processed[msg.channelId] = processed
    this.saveState(state)

    // 群聊不进入普通助手对话，但可以作为用户显式创建的关注任务来源
    if (msg.chatType === 'group') {
      watchManager.onChannelMessage(msg)
      return
    }

    let text = (msg.text ?? '').trim()
    const paired = config.pairedChats.includes(msg.chatId)
    if (text.startsWith('/start')) {
      const rest = text.slice(6).trim()
      const m = /^(?:pair_)?(\d{6,8})$/.exec(rest)
      if (m) text = `/pair ${m[1]}`
    }

    if (text.startsWith('/pair')) {
      const code = text.slice(5).trim()
      const pair = state.pairCodes?.[msg.channelId]
      if (pair && pair.code === code && pair.expiresAt > Date.now() && !paired) {
        const next = this.configs().map((c) =>
          c.id === msg.channelId ? { ...c, pairedChats: [...new Set([...c.pairedChats, msg.chatId])] } : c
        )
        this.saveConfigs(next)
        const s = this.state()
        if (s.pairCodes) delete s.pairCodes[msg.channelId]
        this.saveState(s)
        void this.sendToChannel(msg.channelId, msg.chatId, {
          text: '配对成功。现在可以直接给我发消息，比如「帮我看看今天的未读邮件」。\n发送 /help 查看可用命令。'
        })
      } else if (paired) {
        void this.sendToChannel(msg.channelId, msg.chatId, { text: '这个聊天已经配对过了。' })
      } else {
        void this.sendToChannel(msg.channelId, msg.chatId, {
          text: '配对码无效或已过期。请在设置里重新生成，然后发送 /pair <配对码>。'
        })
      }
      return
    }

    if (!paired) return

    if (msg.actionId) {
      if (msg.actionId.startsWith('prompt:')) {
        void this.handlePromptAction(msg)
        return
      }
    }

    if (text.startsWith('/')) {
      await this.handleCommand(msg, text)
      return
    }

    if (!text && !msg.image) return
    // 私聊消息在进入普通助手前，也可以作为显式配置的 IM 关注来源
    watchManager.onChannelMessage(msg)
    // 远程消息 → Agent Runtime
    const key = this.key(msg.channelId, msg.chatId)
    const sessionId = state.sessions?.[key] ?? crypto.randomUUID()
    const readOnly = getSettings().im.remoteReadOnly || config.readOnlyRemote === true
    const goal = text || '请查看我发来的这张图片，并告诉我你看到了什么。'
    const res = await agentRuntime.startTask(goal, {
      source: 'im',
      sessionId,
      history: state.history?.[key],
      readOnly,
      observe: !readOnly,
      silentDone: true,
      imageDataUrl: msg.image,
      noMemory: !getSettings().im.writeMemory
    }, undefined, (taskId) => {
      const latest = this.state()
      latest.sessions ??= {}
      latest.sessions[key] ??= sessionId
      latest.chatTasks ??= {}
      latest.chatTasks[key] = taskId
      latest.taskChat ??= {}
      latest.taskChat[taskId] = {
        channelId: msg.channelId,
        chatId: msg.chatId,
        conversation: { sessionId, prompt: redactText(goal).slice(0, MAX_HISTORY_CHARS) }
      }
      this.saveState(latest)
      void this.sendToChannel(msg.channelId, msg.chatId, { text: '收到，正在本机处理…' })
    })
    if (res.error || !res.taskId) {
      void this.sendToChannel(msg.channelId, msg.chatId, { text: `任务没启动：${res.error ?? '未知错误'}` })
      return
    }
  }

  private async handlePromptAction(msg: InboundMessage): Promise<void> {
    const parts = (msg.actionId ?? '').split(':')
    // prompt:<promptId>:<kind>:<choice>
    const promptId = parts[1]
    const kind = parts[2]
    const choice = parts.slice(3).join(':')
    const state = this.state()
    const prompt = state.prompts?.[promptId]
    if (!prompt) return
    if (!this.promptOwnedByChat(prompt, msg)) return
    if ((kind === 'confirm' || kind === 'budget') && this.isRemoteReadOnly(msg.channelId)) {
      void this.sendToChannel(msg.channelId, msg.chatId, {
        text: '这个渠道当前是只读模式，不能确认动作或调整预算。请在本机操作。'
      })
      return
    }
    if (kind === 'opt' && prompt.kind === 'ask') {
      const opt = prompt.options?.[Number(choice)]
      if (opt && prompt.questionId) {
        await agentRuntime.answer(prompt.questionId, opt.label)
        delete state.prompts?.[promptId]
        this.saveState(state)
      }
      return
    }
    if (kind === 'budget' && prompt.kind === 'budget' && prompt.taskId) {
      await agentRuntime.budgetDecision(prompt.taskId, choice === 'stop' ? 'stop' : 'continue')
      delete state.prompts?.[promptId]
      this.saveState(state)
      return
    }
    if (kind === 'confirm' && prompt.kind === 'confirm' && prompt.callId) {
      await agentRuntime.confirm(prompt.callId, choice === 'allow', prompt.taskId)
      delete state.prompts?.[promptId]
      this.saveState(state)
    }
  }

  private async handleCommand(msg: InboundMessage, text: string): Promise<void> {
    const [cmd, ...rest] = text.split(/\s+/)
    const arg = rest.join(' ').trim()
    const state = this.state()
    const key = this.key(msg.channelId, msg.chatId)
    const reply = (t: string, actions?: OutboundMessage['actions']): void => {
      void this.sendToChannel(msg.channelId, msg.chatId, { text: t, actions })
    }
    switch (cmd) {
      case '/help':
        reply(
          [
            '可用命令：',
            '/new — 新开会话',
            '/stop — 停止当前任务',
            '/status — 当前任务 / 关注任务状态',
            '/pause / /resume — 暂停 / 恢复所有关注任务',
            '/continue <提示编号> — 预算达到上限时继续',
            '/adjust <新上限> <提示编号> — 调整预算上限',
            '/answer <提示编号> <回答> — 回答提问',
            '/allow <callId> / /deny <callId> — 确认或拒绝工具',
            '/pair <配对码> — 配对'
          ].join('\n')
        )
        return
      case '/new': {
        state.sessions = state.sessions ?? {}
        state.sessions[key] = crypto.randomUUID()
        delete state.history?.[key]
        this.saveState(state)
        reply('已开始新会话。')
        return
      }
      case '/status': {
        const tasks = agentRuntime.listTasks()
        const active = tasks.filter(
          (t) =>
            t.status === 'running' ||
            t.status === 'waiting' ||
            t.status === 'paused' ||
            t.status === 'queued'
        )
        const watches = watchManager.list()
        reply(
          `进行中任务：${active.length}\n${active.map((t) => `· ${t.goal.slice(0, 40)}（${t.status}）`).join('\n')}\n关注任务：${watches.filter((w) => w.enabled).length} 个启用${watchManager.pausedAll() ? '（全部已暂停）' : ''}`
        )
        return
      }
      case '/stop': {
        const taskId = arg && /^task_/.test(arg) ? arg : state.chatTasks?.[key]
        if (taskId) {
          await agentRuntime.stopTask(taskId)
          reply('已停止任务。')
        } else reply('当前没有正在运行的任务。')
        return
      }
      case '/pause':
        watchManager.setPausedAll(true)
        reply('已暂停所有关注任务。')
        return
      case '/resume':
        watchManager.setPausedAll(false)
        reply('已恢复关注任务。')
        return
      case '/continue': {
        const prompt = arg
          ? state.prompts?.[arg]
          : this.latestPrompt(state, msg.channelId, msg.chatId, 'budget')
        if (
          prompt &&
          (!this.promptOwnedByChat(prompt, msg) || this.isRemoteReadOnly(msg.channelId))
        ) {
          reply('这个渠道当前不能继续任务（只读模式或任务属于其他聊天）。')
          return
        }
        if (prompt?.taskId) {
          await agentRuntime.budgetDecision(prompt.taskId, 'continue')
          if (state.prompts) delete state.prompts[prompt.id]
          this.saveState(state)
          reply('已继续任务。')
        } else reply('没有找到待处理的预算提示。')
        return
      }
      case '/adjust': {
        const [limitStr, pid] = rest
        const prompt =
          (pid && state.prompts?.[pid]) ||
          (limitStr && state.prompts?.[limitStr]) ||
          this.latestPrompt(state, msg.channelId, msg.chatId, 'budget')
        if (
          prompt &&
          (!this.promptOwnedByChat(prompt, msg) || this.isRemoteReadOnly(msg.channelId))
        ) {
          reply('这个渠道当前不能调整预算（只读模式或任务属于其他聊天）。')
          return
        }
        const newLimit = Number(limitStr)
        if (prompt?.taskId && Number.isFinite(newLimit) && newLimit > 0) {
          await agentRuntime.budgetDecision(prompt.taskId, 'extend', newLimit)
          if (state.prompts) delete state.prompts[prompt.id]
          this.saveState(state)
          reply(`已把上限调整为 ${newLimit} 并继续。`)
        } else reply('用法：/adjust <新的上限> <提示编号>')
        return
      }
      case '/answer': {
        const [pid, ...answer] = rest
        const prompt = state.prompts?.[pid]
        if (prompt?.kind === 'ask' && prompt.questionId && this.promptOwnedByChat(prompt, msg)) {
          await agentRuntime.answer(prompt.questionId, answer.join(' '))
          if (state.prompts) delete state.prompts[pid]
          this.saveState(state)
          reply('已收到回答。')
        } else reply('没有找到这个提问。')
        return
      }
      case '/allow':
      case '/deny': {
        const callId = arg
        if (!callId) {
          reply('用法：/allow <callId>')
          return
        }
        const p = Object.values(state.prompts ?? {}).find((x) => x.callId === callId)
        if (!p || !this.promptOwnedByChat(p, msg)) {
          reply('没有找到这个确认请求（可能已过期）。')
          return
        }
        if (cmd === '/allow' && this.isRemoteReadOnly(msg.channelId)) {
          reply('这个渠道当前是只读模式，不能批准动作。请在本机操作。')
          return
        }
        await agentRuntime.confirm(callId, cmd === '/allow', p.taskId)
        if (state.prompts) delete state.prompts[p.id]
        this.saveState(state)
        reply(cmd === '/allow' ? '已允许。' : '已拒绝。')
        return
      }
      default:
        reply('不认识的命令，发送 /help 查看帮助。')
    }
  }

  private latestPrompt(
    state: ChannelState,
    channelId: string,
    chatId: string,
    kind: PendingPrompt['kind']
  ): (PendingPrompt & { taskId?: string; channelId?: string; chatId?: string }) | null {
    const rows = Object.values(state.prompts ?? {}).filter(
      (p) =>
        p.kind === kind &&
        (!p.channelId || (p.channelId === channelId && p.chatId === chatId))
    )
    if (!rows.length) return null
    rows.sort((a, b) => b.createdAt - a.createdAt)
    return (rows[0] as PendingPrompt & { taskId?: string; channelId?: string; chatId?: string }) ?? null
  }
}

export const channelManager = new ChannelManager()
