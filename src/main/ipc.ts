import { app, clipboard, dialog, ipcMain, screen, shell, systemPreferences } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentStep, AskPayload, ChatSession, ScreenMap, ShotResult } from '../shared/types'
import type { AgentStartOptions, Automation, ChannelConfig, MemoryKind, MemoryScope, MemorySearchOpts, Watch } from '../shared/agent'
import type { ConfigInfo, ConfigSaveResult, ProbeModelsInput, ProbeModelsResult } from '../shared/config'
import {
  addHistory,
  clearHistory,
  clearSessions,
  deleteSession,
  getSession,
  listSessions,
  saveSession,
  hasJevKey,
  setJevKey,
  dataPath,
  getSettings,
  getStats,
  hasApiKey,
  listHistory,
  recordUsage,
  setApiKey,
  setSettings
} from './store'
import { buildMessages } from './prompts'
import { ApiError, friendlyError, streamChat } from './deepseek'
import { transcribe } from './asr'
import { listVoices, speak, stopSpeaking } from './tts'
import { cancelOverlay, diagScreen, overlayConfirm, overlayReady } from './screenshot'
import { getPermissions, openPermissionPane, requestMicrophone, type PermPane } from './permissions'
import { diagnoseSelection } from './selection'
import { captureForAgent, diagAutomation, runAgentSteps } from './agent'
import { isJevReady, judgeRound, jevDecide } from './judge'
import {
  applyOrbSize,
  applyTopLevel,
  emitChat,
  emitPet,
  hideChat,
  isChatVisible,
  notifySettings,
  openSettings,
  showChat
} from './windows'
import { askFromScreen, toggleChatPanel, toggleVoice, triggerLookAtScreen } from './actions'
import { createTray, destroyTray, refreshTray } from './tray'
import { getPet } from './windows'
import { clamp } from './util'
import { isAppUrl } from './util'
import { agentRuntime } from './agent/runtime'
import { memoryManager } from './memory/manager'
import { skillManager } from './skills/manager'
import { acceptCandidate, dismissCandidate, listCandidates } from './skills/candidates'
import { acceptReviewCandidate, dismissReviewCandidate, listReviewCandidates } from './agent/review'
import { mcpManager } from './mcp/manager'
import type { McpServerConfig } from './mcp/client'
import { executeSearch } from './web/search'
import { webCache } from './web/cache'
import { configPath, ensureConfigFile, getConfig, resetConfig, saveConfig, setProviderKey } from './config'
import { modelOptions, providerKeyStatuses, resolveModelRole, resolveServiceRole } from './config/models'
import { probeProviderModels } from './config/probe'
import { webErrorMessage } from './web/provider'
import { notificationManager } from './proactive/notify'
import { watchManager } from './proactive/watches'
import { automationManager } from './automation/manager'
import { channelManager } from './channels/manager'
import { applyStageSettings, stageState, setStageMouseInteractive } from './stage'

const inflight = new Map<string, AbortController>()

export function registerIpc(): void {
  const handle = ((channel: string, listener: (event: IpcMainInvokeEvent, ...args: never[]) => unknown) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!isAppUrl(event.senderFrame?.url ?? '')) {
        throw new Error('拒绝来自非应用页面的请求')
      }
      return listener(event, ...(args as never[]))
    })) as typeof ipcMain.handle

  handle('chat', async (event, payload: AskPayload) => {
    const id = payload?.id
    if (!id) return { ok: false, error: 'bad request' }

    const settings = getSettings()
    let model
    try {
      model = resolveModelRole('chat')
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      event.sender.send('app:event', { type: 'chat:done', id, error: message })
      return { ok: false, error: message }
    }
    if (model.requiresApiKey && !model.apiKey.trim()) {
      event.sender.send('app:event', { type: 'chat:done', id, error: 'NO_KEY' })
      return { ok: false, error: 'NO_KEY' }
    }

    const ctrl = new AbortController()
    inflight.set(id, ctrl)
    const timer = setTimeout(() => ctrl.abort(), getConfig().params.chatTimeoutMs)

    const messages = buildMessages({
      text: payload.text ?? '',
      mode: payload.mode ?? settings.mode,
      source: payload.source ?? (payload.imageDataUrl ? 'image' : 'typed'),
      imageDataUrl: payload.imageDataUrl,
      context: payload.context,
      history: payload.history,
      intent: payload.intent
    })

    try {
      const { text, usage } = await streamChat({
        apiKey: model.apiKey,
        baseUrl: model.baseUrl,
        model: model.modelId,
        messages,
        signal: ctrl.signal,
        headers: model.headers,
        pricing: model.pricing,
        chatPath: model.chatPath,
        thinkingStyle: model.thinkingStyle,
        extraBody: model.extraBody,
        temperature: model.temperature,
        omitTemperature: model.omitTemperature,
        reasoningEffort: model.reasoningEffort,
        onDelta: (t) => event.sender.send('app:event', { type: 'chat:delta', id, text: t })
      })
      if (usage) {
        recordUsage(usage)
        refreshTray()
      }
      event.sender.send('app:event', { type: 'chat:done', id, usage })
      addHistory({
        ts: Date.now(),
        mode: payload.mode ?? settings.mode,
        question: (payload.text ?? '').slice(0, 500),
        answer: text.slice(0, 8000),
        appName: payload.context?.appName,
        hasImage: Boolean(payload.imageDataUrl)
      })
      return { ok: true, usage }
    } catch (err) {
      if (ctrl.signal.aborted) {
        event.sender.send('app:event', { type: 'chat:done', id })
        return { ok: true }
      }
      const message = friendlyError(err)
      event.sender.send('app:event', { type: 'chat:done', id, error: message })
      return { ok: false, error: message }
    } finally {
      clearTimeout(timer)
      inflight.delete(id)
    }
  })

  handle('chat:cancel', (_e, id: string) => {
    inflight.get(id)?.abort()
    return { ok: true }
  })

  let lastTtsNotice = 0
  handle('speak', async (_e, text: string) => {
    const s = getSettings()
    if (!text) return { ok: false }
    stopSpeaking()
    emitChat({ type: 'speak:state', speaking: true })
    let tts: {
      baseUrl: string
      apiKey: string
      path: string
      headers: Record<string, string>
      requiresApiKey: boolean
    } | null = null
    try {
      const svc = resolveServiceRole('tts')
      tts = {
        baseUrl: svc.baseUrl,
        apiKey: svc.apiKey,
        path: svc.path,
        headers: svc.headers,
        requiresApiKey: svc.requiresApiKey
      }
    } catch {
      /* 配置有误时退回系统语音 */
    }
    let result: 'ok' | 'fallback' = 'ok'
    try {
      result = await speak(text, {
        engine: s.ttsEngine,
        sayVoice: s.voice,
        dsVoice: s.dsVoice,
        rate: s.rate,
        apiKey: tts?.apiKey ?? '',
        baseUrl: tts?.baseUrl ?? '',
        ttsPath: tts?.path,
        headers: tts?.headers,
        requiresApiKey: tts?.requiresApiKey
      })
    } finally {
      emitChat({ type: 'speak:state', speaking: false })
    }
    if (result === 'fallback' && Date.now() - lastTtsNotice > 30_000) {
      lastTtsNotice = Date.now()
      emitChat({
        type: 'toast',
        text: '语音合成没出来，这一句先用系统语音读了',
        kind: 'warn'
      })
    }
    return { ok: true }
  })

  handle('speak:stop', () => {
    stopSpeaking()
    emitChat({ type: 'speak:state', speaking: false })
    return { ok: true }
  })

  handle('voice:submit', async (_e, raw: ArrayBuffer | Uint8Array) => {
    let asr
    try {
      asr = resolveServiceRole('asr')
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    if (asr.requiresApiKey && !asr.apiKey.trim()) return { ok: false, error: 'NO_KEY' }
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
    try {
      const text = await transcribe(bytes, {
        apiKey: asr.apiKey,
        baseUrl: asr.baseUrl,
        path: asr.path,
        headers: asr.headers
      })
      return { ok: true, text }
    } catch (err) {
      return { ok: false, error: friendlyError(err) }
    }
  })

  /* ---------------- 窗口 ---------------- */

  handle('ui:panel', () => {
    showChat('panel')
    return { ok: true }
  })
  handle('ui:bubble', () => {
    showChat('bubble')
    return { ok: true }
  })
  handle('ui:hide', () => {
    hideChat()
    return { ok: true }
  })
  handle('ui:togglePanel', () => {
    toggleChatPanel()
    return { ok: true }
  })
  handle('capture', async () => {
    await askFromScreen()
    return { ok: true }
  })
  handle('voice:toggle', () => {
    toggleVoice()
    return { ok: true }
  })
  handle('call:state', (_e, active: boolean, phase: string) => {
    emitPet({ type: 'call:state', active, phase })
    return { ok: true }
  })

  /* ---------------- 设置 ---------------- */

  handle('settings:get', () => getSettings())
  handle('settings:set', (_e, patch: Record<string, unknown>) => {
    const before = getSettings()
    // API 地址只允许通过配置文件修改；不让渲染层改它，避免 Key 被重定向到别的服务器
    const safePatch = { ...patch }
    delete safePatch['baseUrl']
    const next = setSettings(safePatch as never)
    if (next.openAtLogin !== before.openAtLogin) {
      app.setLoginItemSettings({ openAtLogin: next.openAtLogin })
    }
    if (next.topLevel !== before.topLevel) applyTopLevel()
    if (next.orbSize !== before.orbSize) applyOrbSize()
    if (next.showTray !== before.showTray) {
      if (next.showTray) createTray()
      else destroyTray()
    }
    if (JSON.stringify(next.petNet) !== JSON.stringify(before.petNet)) applyStageSettings()
    notifySettings()
    return next
  })
  handle('settings:setKey', (_e, key: string) => {
    setApiKey(key)
    return { ok: true, hasKey: hasApiKey() }
  })
  handle('settings:hasKey', () => hasApiKey())

  handle('settings:testKey', async () => {
    let model
    try {
      model = resolveModelRole('chat')
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    if (model.requiresApiKey && !model.apiKey.trim()) return { ok: false, error: '还没填 Key' }
    try {
      const body: Record<string, unknown> = {
        model: model.modelId,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        ...(model.thinkingStyle === 'deepseek' ? { thinking: { type: 'disabled' } } : {}),
        ...(model.extraBody ?? {})
      }
      const res = await fetch(`${model.baseUrl}${model.chatPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...model.headers },
        body: JSON.stringify(body)
      })
      if (!res.ok) {
        const body = await res.text()
        return { ok: false, error: friendlyError(new ApiError(res.status, body.slice(0, 200))) }
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: friendlyError(err) }
    }
  })

  /* ---------------- 全局配置 ---------------- */

  const configInfo = (): ConfigInfo => ({
    path: configPath(),
    config: getConfig(),
    options: modelOptions(),
    providerKeys: providerKeyStatuses()
  })
  handle('config:info', () => configInfo())
  handle('config:set', (_e, patch: unknown): ConfigSaveResult => saveConfig(patch))
  handle('config:open', async () => {
    const file = ensureConfigFile()
    const error = await shell.openPath(file)
    return { ok: !error, path: file, error: error || undefined }
  })
  handle('config:reset', (): ConfigInfo => {
    resetConfig()
    return configInfo()
  })
  handle('config:setProviderKey', (_e, providerId: string, key: string) => {
    const res = setProviderKey(providerId, key)
    return { ...res, providerKeys: providerKeyStatuses() }
  })
  handle('config:probeModels', (_e, input: ProbeModelsInput): Promise<ProbeModelsResult> => {
    const safe = input && typeof input === 'object' ? input : {}
    return probeProviderModels(safe)
  })

  /* ---------------- Agent Runtime ---------------- */
  handle('agent:start', async (_e, goal: string, opts: AgentStartOptions = {}) => {
    const res = await agentRuntime.startTask(goal, opts)
    if (res.error === 'NO_KEY') {
      emitChat({ type: 'need-key' })
      openSettings()
      return { taskId: '', error: '还没填 API Key' }
    }
    return res
  })
  handle('agent:stop', (_e, taskId: string) => agentRuntime.stopTask(taskId))
  handle('agent:answer', (_e, questionId: string, text: string) =>
    agentRuntime.answer(questionId, text)
  )
  handle(
    'agent:confirm',
    (_e, callId: string, allow: boolean, _remember?: boolean, taskId?: string) =>
      agentRuntime.confirm(callId, allow, taskId)
  )
  handle(
    'agent:budget-decision',
    (_e, taskId: string, decision: 'continue' | 'extend' | 'stop', extension?: number) =>
      agentRuntime.budgetDecision(taskId, decision, extension)
  )
  handle('agent:compact', (_e, taskId: string) => agentRuntime.compactTask(taskId))
  handle('agent:tasks', () => agentRuntime.listTasks())
  handle('agent:storedTasks', () => agentRuntime.listStoredTasks())
  handle('agent:taskGet', (_e, id: string) => agentRuntime.getTask(id))
  handle('agent:rollback', (_e, taskId: string) => agentRuntime.rollback(taskId))
  handle('agent:resume', (_e, taskId: string) => agentRuntime.resumeTask(taskId))
  handle('agent:exportTask', (_e, taskId: string) => agentRuntime.exportTask(taskId))
  handle('agent:stopAll', async () => {
    const stopped = agentRuntime.stopAll()
    return { ok: true, stopped }
  })

  /* ---------------- Memory ---------------- */
  handle('memory:list', () => memoryManager.list())
  handle('memory:search', (_e, query: string, opts?: MemorySearchOpts) =>
    memoryManager.search(query, opts)
  )
  handle(
    'memory:write',
    (
      _e,
      input: {
        kind: MemoryKind
        content: string
        tags?: string[]
        scope?: MemoryScope
        scopeKey?: string
        importance?: number
        confidence?: number
      }
    ) => {
      const r = memoryManager.write({ ...input, source: 'user' })
      if (r.ok) emitChat({ type: 'memory:changed' })
      return r
    }
  )
  handle('memory:delete', (_e, id: string) => {
    const ok = memoryManager.delete(id)
    if (ok) emitChat({ type: 'memory:changed' })
    return { ok }
  })
  handle('memory:forget', (_e, query: string) => {
    const r = memoryManager.forget({ query })
    emitChat({ type: 'memory:changed' })
    return r
  })
  handle('memory:clear', () => {
    memoryManager.clear()
    emitChat({ type: 'memory:changed' })
    return { ok: true }
  })
  handle('memory:pin', (_e, id: string, pinned: boolean) => {
    const ok = Boolean(memoryManager.update(id, { pinned }))
    if (ok) emitChat({ type: 'memory:changed' })
    return { ok }
  })

  /* ---------------- Skills ---------------- */
  handle('skills:list', () => skillManager.metas())
  handle('skills:read', (_e, name: string) => {
    const raw = skillManager.readRaw(name)
    if (!raw) return null
    return { name: raw.name, body: raw.content, builtin: raw.builtin, dir: raw.dir }
  })
  handle('skills:save', (_e, name: string, content: string) => {
    const r = skillManager.save(name, content)
    if (r.ok) emitChat({ type: 'skills:changed' })
    return r
  })
  handle('skills:import', async () => {
    const picked = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, error: '已取消' }
    const r = skillManager.importFolder(picked.filePaths[0])
    if (r.ok) emitChat({ type: 'skills:changed' })
    return r
  })
  handle('skills:delete', (_e, name: string) => {
    const r = skillManager.delete(name)
    emitChat({ type: 'skills:changed' })
    return r
  })
  handle('skills:toggle', (_e, name: string, enabled: boolean) => {
    skillManager.toggle(name, enabled)
    emitChat({ type: 'skills:changed' })
    return { ok: true }
  })

  /* ---------------- MCP ---------------- */
  handle('skills:candidates', () => listCandidates())
  handle('skills:acceptCandidate', (_e, id: string) => {
    const r = acceptCandidate(id)
    if (r.ok) emitChat({ type: 'skills:changed' })
    return r
  })
  handle('skills:dismissCandidate', (_e, id: string) => dismissCandidate(id))

  handle('review:candidates', () => listReviewCandidates())
  handle('review:acceptCandidate', (_e, id: string) => {
    const r = acceptReviewCandidate(id)
    if (r.ok) emitChat({ type: 'memory:changed' })
    return r
  })
  handle('review:dismissCandidate', (_e, id: string) => dismissReviewCandidate(id))

  handle('mcp:list', () => mcpManager.list())
  handle('mcp:test', (_e, name: string) => mcpManager.test(name))
  handle('mcp:reload', () => {
    mcpManager.reload()
    return { ok: true }
  })
  handle('mcp:setEnabled', (_e, name: string, enabled: boolean) => {
    mcpManager.setEnabled(name, enabled)
    return { ok: true }
  })
  handle(
    'mcp:setTools',
    (_e, name: string, tools: { allow?: string[]; deny?: string[]; confirm?: string[] }) => {
      mcpManager.setTools(name, tools)
      return { ok: true }
    }
  )
  handle('mcp:saveServers', (_e, servers: Record<string, unknown>) => {
    try {
      mcpManager.saveServers(servers as Record<string, McpServerConfig>)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  handle('mcp:setSecrets', (_e, patch: Record<string, string>) => {
    mcpManager.setSecrets(patch)
    return { ok: true }
  })

  /* ---------------- Web ---------------- */
  handle('web:test', async (_e, query: string) => {
    try {
      const res = await executeSearch({ query }, { bypassCache: true })
      return {
        ok: true,
        results: res.results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet }))
      }
    } catch (err) {
      return { ok: false, error: webErrorMessage(err) }
    }
  })
  handle('web:clearCache', () => {
    webCache.clear()
    return { ok: true }
  })

  /* ---------------- Proactive / Notifications / Automations ---------------- */
  handle('notifications:list', () => notificationManager.list())
  handle('notifications:read', (_e, id: string) => {
    notificationManager.markRead(id)
    return { ok: true }
  })
  handle('notifications:delete', (_e, id: string) => {
    notificationManager.delete(id)
    return { ok: true }
  })
  handle('notifications:clear', () => {
    notificationManager.clear()
    return { ok: true }
  })
  handle('watches:list', () => watchManager.list())
  handle('watches:save', (_e, watch: Partial<Watch> & { name: string; goal: string }) =>
    watchManager.upsert(watch)
  )
  handle('watches:delete', (_e, id: string) => watchManager.delete(id))
  handle('watches:toggle', (_e, id: string, enabled: boolean) =>
    watchManager.setEnabled(id, enabled)
  )
  handle('watches:run', (_e, id: string) => watchManager.runNow(id))
  handle('watches:preview', (_e, id: string) => watchManager.runNow(id, { preview: true }))
  handle('watches:paused', () => watchManager.pausedAll())
  handle('watches:pauseAll', (_e, paused: boolean) => {
    watchManager.setPausedAll(paused)
    return { ok: true }
  })
  handle('automations:list', () => automationManager.list())
  handle(
    'automations:save',
    (_e, a: Partial<Automation> & { name: string; goal: string; trigger: Automation['trigger'] }) =>
      automationManager.upsert(a)
  )
  handle('automations:delete', (_e, id: string) => automationManager.delete(id))
  handle('automations:toggle', (_e, id: string, enabled: boolean) =>
    automationManager.setEnabled(id, enabled)
  )
  handle('automations:run', (_e, id: string) => automationManager.runNow(id))
  handle('automations:preview', (_e, id: string) => automationManager.runNow(id, { dryRun: true }))

  /* ---------------- Channels ---------------- */
  handle('channels:list', () => channelManager.list())
  handle('channels:save', (_e, c: Partial<ChannelConfig> & { id: string }) =>
    channelManager.upsert(c)
  )
  handle('channels:delete', (_e, id: string) => channelManager.delete(id))
  handle('channels:toggle', (_e, id: string, enabled: boolean) =>
    channelManager.setEnabled(id, enabled)
  )
  handle('channels:test', (_e, id: string) => channelManager.testChannel(id))
  handle('channels:pairCode', (_e, id: string) => channelManager.generatePairCode(id))
  handle('channels:setSecrets', (_e, id: string, patch: Record<string, string>) =>
    channelManager.setSecrets(id, patch)
  )

  /* ---------------- 子代理宠物网舞台 ---------------- */
  handle('stage:state', () => stageState())
  ipcMain.on('stage:mouse', (e, interactive: boolean) => {
    if (!isAppUrl(e.senderFrame?.url ?? '')) return
    setStageMouseInteractive(Boolean(interactive))
  })

  handle('dialog:chooseFolder', async () => {
    const picked = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: '选择文件夹'
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false }
    return { ok: true, path: picked.filePaths[0] }
  })

  handle('mcp:raw', () => mcpManager.rawServers())
  handle('mcp:remove', (_e, name: string) => {
    const servers = mcpManager.rawServers()
    delete servers[name]
    mcpManager.saveServers(servers)
    return { ok: true }
  })
  handle('mcp:openConfig', async () => {
    const file = dataPath('mcp.json')
    try {
      if (!fs.existsSync(file)) fs.writeFileSync(file, '{\n  "mcpServers": {}\n}\n', { mode: 0o600 })
      const dir = path.dirname(file)
      const err = await shell.openPath(dir)
      return err ? { ok: false, error: err, path: dir } : { ok: true, path: dir }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), path: path.dirname(file) }
    }
  })

  /* ---------------- 其它 ---------------- */

  handle('voices:list', () => listVoices())
  handle('perms:get', () => getPermissions())
  handle('perms:open', (_e, pane: PermPane) => openPermissionPane(pane))
  handle('diag:selection', () => diagnoseSelection())
  handle('diag:screen', () => diagScreen())
  handle('agent:capture', () => captureForAgent())
  handle('agent:automation', () => diagAutomation())
  handle('jev:ready', () => isJevReady())
  handle('jev:judge', (_e, goal: string, contextText: string) => judgeRound(goal, contextText))
  handle('jev:test', async () => {
    const res = await jevDecide('今天天气不错。', {
      positive: { type: 'noul', instructions: '这段话是正面的吗？' }
    })
    return res.ok ? { ok: true, tokens: res.tokens } : { ok: false, error: res.error }
  })
  handle('settings:setJevKey', (_e, key: string) => {
    setJevKey(key)
    return { ok: true, hasKey: hasJevKey() }
  })
  handle('settings:hasJevKey', () => hasJevKey())
  handle('ui:ensure', () => {
    if (!isChatVisible()) showChat('bubble')
    return { ok: true }
  })
  handle('ui:look', () => {
    triggerLookAtScreen()
    return { ok: true }
  })
  handle('agent:run', (_e, token: string, steps: AgentStep[], map: ScreenMap) =>
    runAgentSteps(token, steps, map)
  )
  handle('perms:requestMic', () => requestMicrophone())
  handle('perms:requestAccessibility', () => {
    try {
      return systemPreferences.isTrustedAccessibilityClient(true)
    } catch {
      return false
    }
  })
  handle('clipboard:write', async (_e, text: string) => {
    await clipboard.writeText(text ?? '')
    return { ok: true }
  })

  handle('stats:get', () => getStats())
  handle('history:list', () => listHistory(80))
  handle('history:clear', () => {
    clearHistory()
    return { ok: true }
  })

  handle('sessions:list', () => listSessions())
  handle('sessions:get', (_e, id: string) => getSession(id))
  handle('sessions:save', (_e, session: ChatSession) => {
    saveSession(session)
    return { ok: true }
  })
  handle('sessions:delete', (_e, id: string) => {
    deleteSession(id)
    return { ok: true }
  })
  handle('sessions:clear', () => {
    clearSessions()
    return { ok: true }
  })

  handle('app:openSettings', () => {
    openSettings()
    return { ok: true }
  })
  handle('app:relaunch', () => {
    app.relaunch()
    app.exit(0)
    return { ok: true }
  })
  handle('app:quit', () => {
    app.quit()
    return { ok: true }
  })
  handle('app:openExternal', async (_e, url: string) => {
    if (!/^https?:\/\//i.test(url)) return { ok: false }
    await shell.openExternal(url)
    return { ok: true }
  })

  /* ------------------ 拖动宠物 ------------------ */
  let dragOffset: { x: number; y: number } | null = null

  ipcMain.on('pet:drag-start', (e, x: number, y: number) => {
    if (!isAppUrl(e.senderFrame?.url ?? '')) return
    const pet = getPet()
    if (!pet) return
    const b = pet.getBounds()
    dragOffset = { x: x - b.x, y: y - b.y }
  })

  ipcMain.on('pet:drag-move', (e, x: number, y: number) => {
    if (!isAppUrl(e.senderFrame?.url ?? '')) return
    const pet = getPet()
    if (!pet || !dragOffset) return
    const { width, height } = pet.getBounds()
    const wa = screen.getDisplayNearestPoint({ x, y }).workArea
    const nx = clamp(Math.round(x - dragOffset.x), wa.x, wa.x + wa.width - width)
    const ny = clamp(Math.round(y - dragOffset.y), wa.y, wa.y + wa.height - height)
    pet.setPosition(nx, ny)
  })

  ipcMain.on('pet:drag-end', (e) => {
    if (!isAppUrl(e.senderFrame?.url ?? '')) return
    dragOffset = null
    const pet = getPet()
    if (!pet) return
    const b = pet.getBounds()
    setSettings({ position: { x: b.x, y: b.y } })
  })

  /* ------------------ 框选遮罩 ------------------ */
  handle('overlay:ready', () => overlayReady())
  handle('overlay:confirm', (_e, result: ShotResult) => {
    overlayConfirm(result)
    return { ok: true }
  })
  handle('overlay:cancel', () => {
    cancelOverlay()
    return { ok: true }
  })
}
