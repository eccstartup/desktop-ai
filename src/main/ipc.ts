import { app, clipboard, dialog, ipcMain, screen, shell, systemPreferences } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentStep, AskPayload, ChatSession, ScreenMap, ShotResult } from '../shared/types'
import type { AgentStartOptions, Automation, ChannelConfig, MemoryKind, MemoryScope, MemorySearchOpts, Watch } from '../shared/agent'
import {
  addHistory,
  clearHistory,
  clearSessions,
  deleteSession,
  getSession,
  listSessions,
  saveSession,
  getApiKey,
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
import { agentRuntime } from './agent/runtime'
import { memoryManager } from './memory/manager'
import { skillManager } from './skills/manager'
import { acceptCandidate, dismissCandidate, listCandidates } from './skills/candidates'
import { acceptReviewCandidate, dismissReviewCandidate, listReviewCandidates } from './agent/review'
import { mcpManager } from './mcp/manager'
import type { McpServerConfig } from './mcp/client'
import { executeSearch } from './web/search'
import { webCache } from './web/cache'
import { webErrorMessage } from './web/provider'
import { notificationManager } from './proactive/notify'
import { watchManager } from './proactive/watches'
import { automationManager } from './automation/manager'
import { channelManager } from './channels/manager'
import { applyStageSettings, stageState, setStageMouseInteractive } from './stage'

const inflight = new Map<string, AbortController>()

export function registerIpc(): void {
  ipcMain.handle('chat', async (event, payload: AskPayload) => {
    const id = payload?.id
    if (!id) return { ok: false, error: 'bad request' }

    const settings = getSettings()
    const key = getApiKey()
    if (!key.trim()) {
      event.sender.send('app:event', { type: 'chat:done', id, error: 'NO_KEY' })
      return { ok: false, error: 'NO_KEY' }
    }

    const ctrl = new AbortController()
    inflight.set(id, ctrl)
    const timer = setTimeout(() => ctrl.abort(), 180_000)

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
        apiKey: key,
        baseUrl: settings.baseUrl,
        model: settings.model,
        messages,
        signal: ctrl.signal,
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

  ipcMain.handle('chat:cancel', (_e, id: string) => {
    inflight.get(id)?.abort()
    return { ok: true }
  })

  let lastTtsNotice = 0
  ipcMain.handle('speak', async (_e, text: string) => {
    const s = getSettings()
    if (!text) return { ok: false }
    stopSpeaking()
    emitChat({ type: 'speak:state', speaking: true })
    let result: 'ok' | 'fallback' = 'ok'
    try {
      result = await speak(text, {
        engine: s.ttsEngine,
        sayVoice: s.voice,
        dsVoice: s.dsVoice,
        rate: s.rate,
        apiKey: getApiKey(),
        baseUrl: s.baseUrl
      })
    } finally {
      emitChat({ type: 'speak:state', speaking: false })
    }
    if (result === 'fallback' && Date.now() - lastTtsNotice > 30_000) {
      lastTtsNotice = Date.now()
      emitChat({
        type: 'toast',
        text: 'DeepSeek 语音没合成出来，这一句先用系统语音读了',
        kind: 'warn'
      })
    }
    return { ok: true }
  })

  ipcMain.handle('speak:stop', () => {
    stopSpeaking()
    emitChat({ type: 'speak:state', speaking: false })
    return { ok: true }
  })

  ipcMain.handle('voice:submit', async (_e, raw: ArrayBuffer | Uint8Array) => {
    const key = getApiKey()
    if (!key.trim()) return { ok: false, error: 'NO_KEY' }
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
    try {
      const text = await transcribe(bytes, key, getSettings().baseUrl)
      return { ok: true, text }
    } catch (err) {
      return { ok: false, error: friendlyError(err) }
    }
  })

  /* ---------------- 窗口 ---------------- */

  ipcMain.handle('ui:panel', () => {
    showChat('panel')
    return { ok: true }
  })
  ipcMain.handle('ui:bubble', () => {
    showChat('bubble')
    return { ok: true }
  })
  ipcMain.handle('ui:hide', () => {
    hideChat()
    return { ok: true }
  })
  ipcMain.handle('ui:togglePanel', () => {
    toggleChatPanel()
    return { ok: true }
  })
  ipcMain.handle('capture', async () => {
    await askFromScreen()
    return { ok: true }
  })
  ipcMain.handle('voice:toggle', () => {
    toggleVoice()
    return { ok: true }
  })
  ipcMain.handle('call:state', (_e, active: boolean, phase: string) => {
    emitPet({ type: 'call:state', active, phase })
    return { ok: true }
  })

  /* ---------------- 设置 ---------------- */

  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:set', (_e, patch: Record<string, unknown>) => {
    const before = getSettings()
    const next = setSettings(patch as never)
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
  ipcMain.handle('settings:setKey', (_e, key: string) => {
    setApiKey(key)
    return { ok: true, hasKey: hasApiKey() }
  })
  ipcMain.handle('settings:hasKey', () => hasApiKey())

  ipcMain.handle('settings:testKey', async () => {
    const key = getApiKey()
    if (!key.trim()) return { ok: false, error: '还没填 Key' }
    const s = getSettings()
    try {
      const res = await fetch(`${s.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: s.model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
          thinking: { type: 'disabled' }
        })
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

  /* ---------------- Agent Runtime ---------------- */
  ipcMain.handle('agent:start', async (_e, goal: string, opts: AgentStartOptions = {}) => {
    const res = await agentRuntime.startTask(goal, opts)
    if (res.error === 'NO_KEY') {
      emitChat({ type: 'need-key' })
      openSettings()
      return { taskId: '', error: '还没填 API Key' }
    }
    return res
  })
  ipcMain.handle('agent:stop', (_e, taskId: string) => agentRuntime.stopTask(taskId))
  ipcMain.handle('agent:answer', (_e, questionId: string, text: string) =>
    agentRuntime.answer(questionId, text)
  )
  ipcMain.handle('agent:confirm', (_e, callId: string, allow: boolean, _remember?: boolean) =>
    agentRuntime.confirm(callId, allow)
  )
  ipcMain.handle(
    'agent:budget-decision',
    (_e, taskId: string, decision: 'continue' | 'extend' | 'stop', extension?: number) =>
      agentRuntime.budgetDecision(taskId, decision, extension)
  )
  ipcMain.handle('agent:compact', (_e, taskId: string) => agentRuntime.compactTask(taskId))
  ipcMain.handle('agent:tasks', () => agentRuntime.listTasks())
  ipcMain.handle('agent:storedTasks', () => agentRuntime.listStoredTasks())
  ipcMain.handle('agent:taskGet', (_e, id: string) => agentRuntime.getTask(id))
  ipcMain.handle('agent:rollback', (_e, taskId: string) => agentRuntime.rollback(taskId))
  ipcMain.handle('agent:resume', (_e, taskId: string) => agentRuntime.resumeTask(taskId))
  ipcMain.handle('agent:exportTask', (_e, taskId: string) => agentRuntime.exportTask(taskId))
  ipcMain.handle('agent:stopAll', async () => {
    const stopped = agentRuntime.stopAll()
    return { ok: true, stopped }
  })

  /* ---------------- Memory ---------------- */
  ipcMain.handle('memory:list', () => memoryManager.list())
  ipcMain.handle('memory:search', (_e, query: string, opts?: MemorySearchOpts) =>
    memoryManager.search(query, opts)
  )
  ipcMain.handle(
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
  ipcMain.handle('memory:delete', (_e, id: string) => {
    const ok = memoryManager.delete(id)
    if (ok) emitChat({ type: 'memory:changed' })
    return { ok }
  })
  ipcMain.handle('memory:forget', (_e, query: string) => {
    const r = memoryManager.forget({ query })
    emitChat({ type: 'memory:changed' })
    return r
  })
  ipcMain.handle('memory:clear', () => {
    memoryManager.clear()
    emitChat({ type: 'memory:changed' })
    return { ok: true }
  })
  ipcMain.handle('memory:pin', (_e, id: string, pinned: boolean) => {
    const ok = Boolean(memoryManager.update(id, { pinned }))
    if (ok) emitChat({ type: 'memory:changed' })
    return { ok }
  })

  /* ---------------- Skills ---------------- */
  ipcMain.handle('skills:list', () => skillManager.metas())
  ipcMain.handle('skills:read', (_e, name: string) => {
    const raw = skillManager.readRaw(name)
    if (!raw) return null
    return { name: raw.name, body: raw.content, builtin: raw.builtin, dir: raw.dir }
  })
  ipcMain.handle('skills:save', (_e, name: string, content: string) => {
    const r = skillManager.save(name, content)
    if (r.ok) emitChat({ type: 'skills:changed' })
    return r
  })
  ipcMain.handle('skills:import', async () => {
    const picked = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, error: '已取消' }
    const r = skillManager.importFolder(picked.filePaths[0])
    if (r.ok) emitChat({ type: 'skills:changed' })
    return r
  })
  ipcMain.handle('skills:delete', (_e, name: string) => {
    const r = skillManager.delete(name)
    emitChat({ type: 'skills:changed' })
    return r
  })
  ipcMain.handle('skills:toggle', (_e, name: string, enabled: boolean) => {
    skillManager.toggle(name, enabled)
    emitChat({ type: 'skills:changed' })
    return { ok: true }
  })

  /* ---------------- MCP ---------------- */
  ipcMain.handle('skills:candidates', () => listCandidates())
  ipcMain.handle('skills:acceptCandidate', (_e, id: string) => {
    const r = acceptCandidate(id)
    if (r.ok) emitChat({ type: 'skills:changed' })
    return r
  })
  ipcMain.handle('skills:dismissCandidate', (_e, id: string) => dismissCandidate(id))

  ipcMain.handle('review:candidates', () => listReviewCandidates())
  ipcMain.handle('review:acceptCandidate', (_e, id: string) => {
    const r = acceptReviewCandidate(id)
    if (r.ok) emitChat({ type: 'memory:changed' })
    return r
  })
  ipcMain.handle('review:dismissCandidate', (_e, id: string) => dismissReviewCandidate(id))

  ipcMain.handle('mcp:list', () => mcpManager.list())
  ipcMain.handle('mcp:test', (_e, name: string) => mcpManager.test(name))
  ipcMain.handle('mcp:reload', () => {
    mcpManager.reload()
    return { ok: true }
  })
  ipcMain.handle('mcp:setEnabled', (_e, name: string, enabled: boolean) => {
    mcpManager.setEnabled(name, enabled)
    return { ok: true }
  })
  ipcMain.handle(
    'mcp:setTools',
    (_e, name: string, tools: { allow?: string[]; deny?: string[]; confirm?: string[] }) => {
      mcpManager.setTools(name, tools)
      return { ok: true }
    }
  )
  ipcMain.handle('mcp:saveServers', (_e, servers: Record<string, unknown>) => {
    try {
      mcpManager.saveServers(servers as Record<string, McpServerConfig>)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('mcp:setSecrets', (_e, patch: Record<string, string>) => {
    mcpManager.setSecrets(patch)
    return { ok: true }
  })

  /* ---------------- Web ---------------- */
  ipcMain.handle('web:test', async (_e, query: string) => {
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
  ipcMain.handle('web:clearCache', () => {
    webCache.clear()
    return { ok: true }
  })

  /* ---------------- Proactive / Notifications / Automations ---------------- */
  ipcMain.handle('notifications:list', () => notificationManager.list())
  ipcMain.handle('notifications:read', (_e, id: string) => {
    notificationManager.markRead(id)
    return { ok: true }
  })
  ipcMain.handle('notifications:delete', (_e, id: string) => {
    notificationManager.delete(id)
    return { ok: true }
  })
  ipcMain.handle('notifications:clear', () => {
    notificationManager.clear()
    return { ok: true }
  })
  ipcMain.handle('watches:list', () => watchManager.list())
  ipcMain.handle('watches:save', (_e, watch: Partial<Watch> & { name: string; goal: string }) =>
    watchManager.upsert(watch)
  )
  ipcMain.handle('watches:delete', (_e, id: string) => watchManager.delete(id))
  ipcMain.handle('watches:toggle', (_e, id: string, enabled: boolean) =>
    watchManager.setEnabled(id, enabled)
  )
  ipcMain.handle('watches:run', (_e, id: string) => watchManager.runNow(id))
  ipcMain.handle('watches:preview', (_e, id: string) => watchManager.runNow(id, { preview: true }))
  ipcMain.handle('watches:paused', () => watchManager.pausedAll())
  ipcMain.handle('watches:pauseAll', (_e, paused: boolean) => {
    watchManager.setPausedAll(paused)
    return { ok: true }
  })
  ipcMain.handle('automations:list', () => automationManager.list())
  ipcMain.handle(
    'automations:save',
    (_e, a: Partial<Automation> & { name: string; goal: string; trigger: Automation['trigger'] }) =>
      automationManager.upsert(a)
  )
  ipcMain.handle('automations:delete', (_e, id: string) => automationManager.delete(id))
  ipcMain.handle('automations:toggle', (_e, id: string, enabled: boolean) =>
    automationManager.setEnabled(id, enabled)
  )
  ipcMain.handle('automations:run', (_e, id: string) => automationManager.runNow(id))
  ipcMain.handle('automations:preview', (_e, id: string) => automationManager.runNow(id, { dryRun: true }))

  /* ---------------- Channels ---------------- */
  ipcMain.handle('channels:list', () => channelManager.list())
  ipcMain.handle('channels:save', (_e, c: Partial<ChannelConfig> & { id: string }) =>
    channelManager.upsert(c)
  )
  ipcMain.handle('channels:delete', (_e, id: string) => channelManager.delete(id))
  ipcMain.handle('channels:toggle', (_e, id: string, enabled: boolean) =>
    channelManager.setEnabled(id, enabled)
  )
  ipcMain.handle('channels:test', (_e, id: string) => channelManager.testChannel(id))
  ipcMain.handle('channels:pairCode', (_e, id: string) => channelManager.generatePairCode(id))
  ipcMain.handle('channels:setSecrets', (_e, id: string, patch: Record<string, string>) =>
    channelManager.setSecrets(id, patch)
  )

  /* ---------------- 子代理宠物网舞台 ---------------- */
  ipcMain.handle('stage:state', () => stageState())
  ipcMain.on('stage:mouse', (_e, interactive: boolean) => setStageMouseInteractive(Boolean(interactive)))

  ipcMain.handle('dialog:chooseFolder', async () => {
    const picked = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: '选择文件夹'
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false }
    return { ok: true, path: picked.filePaths[0] }
  })

  ipcMain.handle('mcp:raw', () => mcpManager.rawServers())
  ipcMain.handle('mcp:remove', (_e, name: string) => {
    const servers = mcpManager.rawServers()
    delete servers[name]
    mcpManager.saveServers(servers)
    return { ok: true }
  })
  ipcMain.handle('mcp:openConfig', async () => {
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

  ipcMain.handle('voices:list', () => listVoices())
  ipcMain.handle('perms:get', () => getPermissions())
  ipcMain.handle('perms:open', (_e, pane: PermPane) => openPermissionPane(pane))
  ipcMain.handle('diag:selection', () => diagnoseSelection())
  ipcMain.handle('diag:screen', () => diagScreen())
  ipcMain.handle('agent:capture', () => captureForAgent())
  ipcMain.handle('agent:automation', () => diagAutomation())
  ipcMain.handle('jev:ready', () => isJevReady())
  ipcMain.handle('jev:judge', (_e, goal: string, contextText: string) => judgeRound(goal, contextText))
  ipcMain.handle('jev:test', async () => {
    const res = await jevDecide('今天天气不错。', {
      positive: { type: 'noul', instructions: '这段话是正面的吗？' }
    })
    return res.ok ? { ok: true, tokens: res.tokens } : { ok: false, error: res.error }
  })
  ipcMain.handle('settings:setJevKey', (_e, key: string) => {
    setJevKey(key)
    return { ok: true, hasKey: hasJevKey() }
  })
  ipcMain.handle('settings:hasJevKey', () => hasJevKey())
  ipcMain.handle('ui:ensure', () => {
    if (!isChatVisible()) showChat('bubble')
    return { ok: true }
  })
  ipcMain.handle('ui:look', () => {
    triggerLookAtScreen()
    return { ok: true }
  })
  ipcMain.handle('agent:run', (_e, token: string, steps: AgentStep[], map: ScreenMap) =>
    runAgentSteps(token, steps, map)
  )
  ipcMain.handle('perms:requestMic', () => requestMicrophone())
  ipcMain.handle('perms:requestAccessibility', () => {
    try {
      return systemPreferences.isTrustedAccessibilityClient(true)
    } catch {
      return false
    }
  })
  ipcMain.handle('clipboard:write', async (_e, text: string) => {
    await clipboard.writeText(text ?? '')
    return { ok: true }
  })

  ipcMain.handle('stats:get', () => getStats())
  ipcMain.handle('history:list', () => listHistory(80))
  ipcMain.handle('history:clear', () => {
    clearHistory()
    return { ok: true }
  })

  ipcMain.handle('sessions:list', () => listSessions())
  ipcMain.handle('sessions:get', (_e, id: string) => getSession(id))
  ipcMain.handle('sessions:save', (_e, session: ChatSession) => {
    saveSession(session)
    return { ok: true }
  })
  ipcMain.handle('sessions:delete', (_e, id: string) => {
    deleteSession(id)
    return { ok: true }
  })
  ipcMain.handle('sessions:clear', () => {
    clearSessions()
    return { ok: true }
  })

  ipcMain.handle('app:openSettings', () => {
    openSettings()
    return { ok: true }
  })
  ipcMain.handle('app:relaunch', () => {
    app.relaunch()
    app.exit(0)
    return { ok: true }
  })
  ipcMain.handle('app:quit', () => {
    app.quit()
    return { ok: true }
  })
  ipcMain.handle('app:openExternal', async (_e, url: string) => {
    if (!/^https?:\/\//i.test(url)) return { ok: false }
    await shell.openExternal(url)
    return { ok: true }
  })

  /* ------------------ 拖动宠物 ------------------ */
  let dragOffset: { x: number; y: number } | null = null

  ipcMain.on('pet:drag-start', (_e, x: number, y: number) => {
    const pet = getPet()
    if (!pet) return
    const b = pet.getBounds()
    dragOffset = { x: x - b.x, y: y - b.y }
  })

  ipcMain.on('pet:drag-move', (_e, x: number, y: number) => {
    const pet = getPet()
    if (!pet || !dragOffset) return
    const { width, height } = pet.getBounds()
    const wa = screen.getDisplayNearestPoint({ x, y }).workArea
    const nx = clamp(Math.round(x - dragOffset.x), wa.x, wa.x + wa.width - width)
    const ny = clamp(Math.round(y - dragOffset.y), wa.y, wa.y + wa.height - height)
    pet.setPosition(nx, ny)
  })

  ipcMain.on('pet:drag-end', () => {
    dragOffset = null
    const pet = getPet()
    if (!pet) return
    const b = pet.getBounds()
    setSettings({ position: { x: b.x, y: b.y } })
  })

  /* ------------------ 框选遮罩 ------------------ */
  ipcMain.handle('overlay:ready', () => overlayReady())
  ipcMain.handle('overlay:confirm', (_e, result: ShotResult) => {
    overlayConfirm(result)
    return { ok: true }
  })
  ipcMain.handle('overlay:cancel', () => {
    cancelOverlay()
    return { ok: true }
  })
}
