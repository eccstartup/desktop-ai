import { app, clipboard, ipcMain, screen, shell, systemPreferences } from 'electron'
import type { AgentStep, AskPayload, ChatSession, ScreenMap, ShotResult } from '../shared/types'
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

  /* ---------------- 其它 ---------------- */

  ipcMain.handle('voices:list', () => listVoices())
  ipcMain.handle('perms:get', () => getPermissions())
  ipcMain.handle('perms:open', (_e, pane: PermPane) => openPermissionPane(pane))
  ipcMain.handle('diag:selection', () => diagnoseSelection())
  ipcMain.handle('diag:screen', () => diagScreen())
  ipcMain.handle('agent:capture', () => captureForAgent())
  ipcMain.handle('agent:automation', () => diagAutomation())
  ipcMain.handle('jev:ready', () => isJevReady())
  ipcMain.handle('jev:judge', (_e, goal: string, imageDataUrl: string) => judgeRound(goal, imageDataUrl))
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
