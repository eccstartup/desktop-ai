import React, { Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'

// 每个窗口只加载自己那一个视图。之前所有窗口都会加载 ChatApp 等全部代码（约 2 MB JS），
// 桌面宠物这种 96×96 的小窗也要背着整套聊天界面，白占内存和启动时间。
// 用动态 import 后 Vite 会按视图拆包，窗口打开时再取对应 chunk。
const ChatApp = lazy(() => import('./views/ChatApp').then((m) => ({ default: m.ChatApp })))
const PetApp = lazy(() => import('./views/PetApp').then((m) => ({ default: m.PetApp })))
const OverlayApp = lazy(() => import('./views/OverlayApp').then((m) => ({ default: m.OverlayApp })))
const SettingsApp = lazy(() => import('./views/SettingsApp').then((m) => ({ default: m.SettingsApp })))
const StageApp = lazy(() => import('./views/StageApp').then((m) => ({ default: m.StageApp })))
const LinesApp = lazy(() => import('./views/LinesApp').then((m) => ({ default: m.LinesApp })))
const GreetingApp = lazy(() => import('./views/GreetingApp').then((m) => ({ default: m.GreetingApp })))
const SpeechApp = lazy(() => import('./views/SpeechApp').then((m) => ({ default: m.SpeechApp })))
const ScreenTextApp = lazy(() => import('./views/ScreenTextApp').then((m) => ({ default: m.ScreenTextApp })))
const MessengerApp = lazy(() => import('./views/MessengerApp').then((m) => ({ default: m.MessengerApp })))
const MissionsApp = lazy(() => import('./views/MissionsApp').then((m) => ({ default: m.MissionsApp })))
const DocumentsApp = lazy(() => import('./views/DocumentsApp').then((m) => ({ default: m.DocumentsApp })))

const view = (location.hash.replace(/^#\/?/, '') || 'assistant').split('?')[0]
document.body.dataset.view = view

// 桌宠动画每帧都在重绘透明窗口，实测常驻 GPU + renderer 能耗可达 150 mW 以上。
// 只有用户正在这个窗口里操作时才让动画跑，停手 2.5 秒后自动冻结；隐藏时立即冻结。
// 规则在 styles.css 里用 html[data-motion='on'] 控制，不会影响加载/流式省略号等状态动画。
const MOTION_IDLE_MS = 2500
let motionTimer: number | undefined

function sleepMotion(): void {
  if (motionTimer !== undefined) {
    window.clearTimeout(motionTimer)
    motionTimer = undefined
  }
  document.documentElement.dataset.motion = 'off'
}

function wakeMotion(): void {
  if (document.visibilityState !== 'visible') return
  if (document.documentElement.dataset.motion !== 'on') {
    document.documentElement.dataset.motion = 'on'
  }
  if (motionTimer !== undefined) window.clearTimeout(motionTimer)
  motionTimer = window.setTimeout(sleepMotion, MOTION_IDLE_MS)
}

window.addEventListener('pointermove', wakeMotion, { passive: true })
window.addEventListener('pointerdown', wakeMotion, { passive: true })
window.addEventListener('keydown', wakeMotion, { passive: true })
window.addEventListener('wheel', wakeMotion, { passive: true })
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') wakeMotion()
  else sleepMotion()
})
wakeMotion()

function Root() {
  const View =
    view === 'overlay'
      ? OverlayApp
      : view === 'settings'
        ? SettingsApp
        : view === 'pet'
          ? PetApp
          : view === 'stage'
            ? StageApp
            : view === 'lines'
              ? LinesApp
              : view === 'greeting'
                ? GreetingApp
                : view === 'speech'
                  ? SpeechApp
                  : view === 'screen-text'
                    ? ScreenTextApp
                    : view === 'messages'
                      ? MessengerApp
                      : view === 'missions'
                        ? MissionsApp
                        : view === 'documents'
                          ? DocumentsApp
                    : ChatApp
  return (
    <Suspense fallback={null}>
      <View />
    </Suspense>
  )
}

// macOS 的 Caps Lock「中英切换」只对当前激活的应用生效；知了为了不切 Space，
// 聊天窗、设置窗都是非激活 NSPanel，系统不会替面板切输入源。面板里 Chromium
// 仍会把 CapsLock 的 keyup 发给页面（一次按下会连发两三条相邻事件），所以这里
// 按一次按键补一次切换；是否该由 Caps Lock 切换由主进程按系统设置判断。
// Caps Lock 切换是应用级行为：焦点在按钮、消息等非输入框元素上时也必须生效。
let capsLockSwitching = false
let capsLockQueued = false
let lastCapsLockAt = 0

function runCapsLockSwitch(): void {
  capsLockSwitching = true
  void window.zhiliao
    .toggleInputSource()
    .catch(() => undefined)
    .finally(() => {
      capsLockSwitching = false
      if (capsLockQueued) {
        capsLockQueued = false
        runCapsLockSwitch()
      }
    })
}

function onCapsLockSwitchKey(event: KeyboardEvent): void {
  if (event.key !== 'CapsLock' || event.repeat) return
  const now = Date.now()
  // 同一次按下 Chromium 会给两三条相邻的 CapsLock 事件，按手势去重；
  // 去重窗口不能太大，否则用户连续快按几次会被吃掉。
  if (now - lastCapsLockAt < 80) return
  lastCapsLockAt = now
  if (capsLockSwitching) {
    capsLockQueued = true
    return
  }
  runCapsLockSwitch()
}
window.addEventListener('keydown', onCapsLockSwitchKey)
window.addEventListener('keyup', onCapsLockSwitchKey)

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
)
