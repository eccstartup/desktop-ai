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
                    : ChatApp
  return (
    <Suspense fallback={null}>
      <View />
    </Suspense>
  )
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
)
