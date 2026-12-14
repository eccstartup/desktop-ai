import { contextBridge, ipcRenderer } from 'electron'
import type { ZhiliaoApi } from '../shared/api'

const api: ZhiliaoApi = {
  onEvent(cb) {
    const listener = (_e: Electron.IpcRendererEvent, data: Parameters<typeof cb>[0]): void => cb(data)
    ipcRenderer.on('app:event', listener)
    return () => ipcRenderer.removeListener('app:event', listener)
  },
  chat: (payload) => ipcRenderer.invoke('chat', payload),
  cancelChat: (id) => ipcRenderer.invoke('chat:cancel', id),
  speak: (text) => ipcRenderer.invoke('speak', text),
  stopSpeak: () => ipcRenderer.invoke('speak:stop'),
  submitAudio: (buffer) => ipcRenderer.invoke('voice:submit', buffer),
  capture: () => ipcRenderer.invoke('capture'),
  showPanel: () => ipcRenderer.invoke('ui:panel'),
  showBubble: () => ipcRenderer.invoke('ui:bubble'),
  hideChat: () => ipcRenderer.invoke('ui:hide'),
  togglePanel: () => ipcRenderer.invoke('ui:togglePanel'),
  voiceToggle: () => ipcRenderer.invoke('voice:toggle'),
  callState: (active, phase) => ipcRenderer.invoke('call:state', active, phase),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setApiKey: (key) => ipcRenderer.invoke('settings:setKey', key),
  hasApiKey: () => ipcRenderer.invoke('settings:hasKey'),
  testKey: () => ipcRenderer.invoke('settings:testKey'),
  voices: () => ipcRenderer.invoke('voices:list'),
  permissions: () => ipcRenderer.invoke('perms:get'),
  openPermission: (pane) => ipcRenderer.invoke('perms:open', pane),
  requestMic: () => ipcRenderer.invoke('perms:requestMic'),
  stats: () => ipcRenderer.invoke('stats:get'),
  history: () => ipcRenderer.invoke('history:list'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  sessions: () => ipcRenderer.invoke('sessions:list'),
  sessionGet: (id) => ipcRenderer.invoke('sessions:get', id),
  sessionSave: (session) => ipcRenderer.invoke('sessions:save', session),
  sessionDelete: (id) => ipcRenderer.invoke('sessions:delete', id),
  sessionClear: () => ipcRenderer.invoke('sessions:clear'),
  openSettings: () => ipcRenderer.invoke('app:openSettings'),
  quit: () => ipcRenderer.invoke('app:quit'),
  relaunch: () => ipcRenderer.invoke('app:relaunch'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  copy: (text) => ipcRenderer.invoke('clipboard:write', text),
  requestAccessibility: () => ipcRenderer.invoke('perms:requestAccessibility'),
  diagnoseSelection: () => ipcRenderer.invoke('diag:selection'),
  diagnoseScreen: () => ipcRenderer.invoke('diag:screen'),
  agentCapture: () => ipcRenderer.invoke('agent:capture'),
  agentAutomation: () => ipcRenderer.invoke('agent:automation'),
  jevReady: () => ipcRenderer.invoke('jev:ready'),
  jevJudge: (goal, ctx) => ipcRenderer.invoke('jev:judge', goal, ctx),
  jevTest: () => ipcRenderer.invoke('jev:test'),
  setJevKey: (key) => ipcRenderer.invoke('settings:setJevKey', key),
  hasJevKey: () => ipcRenderer.invoke('settings:hasJevKey'),
  lookAtScreen: () => ipcRenderer.invoke('ui:look'),
  ensureChat: () => ipcRenderer.invoke('ui:ensure'),
  agentRun: (token, steps, map) => ipcRenderer.invoke('agent:run', token, steps, map),
  petDragStart: (x, y) => ipcRenderer.send('pet:drag-start', x, y),
  petDragMove: (x, y) => ipcRenderer.send('pet:drag-move', x, y),
  petDragEnd: () => ipcRenderer.send('pet:drag-end'),
  overlay: {
    ready: () => ipcRenderer.invoke('overlay:ready'),
    confirm: (result) => ipcRenderer.invoke('overlay:confirm', result),
    cancel: () => ipcRenderer.invoke('overlay:cancel')
  }
}

contextBridge.exposeInMainWorld('zhiliao', api)
