import type { OverlaySource } from '../../../shared/api'

/** 本地界面预览用的假桌面图（真机上不会走到这里） */
export function makeDemoDesktop(): OverlaySource {
  const w = 1440
  const h = 900
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no canvas')
  const grad = ctx.createLinearGradient(0, 0, 0, h)
  grad.addColorStop(0, '#1b2436')
  grad.addColorStop(1, '#0e131d')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(180, 120, 1040, 640)
  ctx.fillStyle = '#e9edf3'
  ctx.fillRect(180, 120, 1040, 54)
  ctx.fillStyle = '#ff6b6b'
  ctx.beginPath()
  ctx.arc(210, 147, 6, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#ffd166'
  ctx.beginPath()
  ctx.arc(230, 147, 6, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#6ee7a8'
  ctx.beginPath()
  ctx.arc(250, 147, 6, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = '#111827'
  ctx.font = '600 34px -apple-system, "PingFang SC", sans-serif'
  ctx.fillText('推理成本为什么突然降下来了', 240, 250)
  ctx.font = '18px -apple-system, "PingFang SC", sans-serif'
  ctx.fillStyle = '#4b5563'
  const lines = [
    '过去一年，单位 token 的价格下降了将近十倍。',
    '原因不是模型变小，而是「专家混合」架构让每次推理',
    '只激活一部分参数，同时 KV Cache 让长对话的复用率',
    '大幅提升。这两件事叠加，才让边际成本变成这样。'
  ]
  lines.forEach((t, i) => ctx.fillText(t, 240, 320 + i * 34))

  ctx.fillStyle = '#f3f4f6'
  ctx.fillRect(240, 480, 520, 220)
  const bars = [40, 90, 70, 140, 120, 190, 160]
  bars.forEach((v, i) => {
    ctx.fillStyle = i > 4 ? '#ff7a45' : '#ffc069'
    ctx.fillRect(270 + i * 66, 660 - v, 40, v)
  })
  ctx.strokeStyle = '#d1d5db'
  ctx.beginPath()
  ctx.moveTo(250, 665)
  ctx.lineTo(740, 665)
  ctx.stroke()

  ctx.fillStyle = '#111827'
  ctx.font = '600 20px -apple-system, "PingFang SC", sans-serif'
  ctx.fillText('每百万 token 成本', 820, 520)
  ctx.fillStyle = '#ff7a45'
  ctx.font = '600 44px -apple-system, "PingFang SC", sans-serif'
  ctx.fillText('$0.15', 820, 580)
  ctx.fillStyle = '#6b7280'
  ctx.font = '16px -apple-system, "PingFang SC", sans-serif'
  ctx.fillText('较去年同期 -92%', 820, 612)

  return {
    image: canvas.toDataURL('image/png'),
    cssWidth: w,
    cssHeight: h,
    pixelWidth: w,
    pixelHeight: h
  }
}

