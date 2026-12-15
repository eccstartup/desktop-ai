import { useCallback, useEffect, useRef, useState } from 'react'
import { encodeWav } from '../lib/wav'

export type RecorderMode = 'listen' | 'monitor'

interface Options {
  onDone: (wav: ArrayBuffer, seconds: number) => void
  onError: (message: string) => void
  /** 监听到有人开口（用于「打电话」里打断朗读） */
  onSpeechStart?: () => void
}

export interface Recorder {
  recording: boolean
  level: number
  start: (mode?: RecorderMode) => Promise<void>
  stop: () => void
  cancel: () => void
  /** 丢掉已经攒下的音频，从当下重新开始 */
  reset: () => void
  /** 把最近 N 秒音频打成一个 WAV，用来做「是否真的在说话」的确认 */
  snapshot: (seconds?: number) => ArrayBuffer | null
  setMode: (mode: RecorderMode) => void
}

const MAX_SECONDS = 90
const SILENCE_MS = 1300
/** 正常说话的门槛 */
const VOICE_LEVEL = 0.012
/** 朗读期间判断「用户插话」的门槛，要明显高于喇叭漏音 */
const BARGE_LEVEL = 0.045
/** 连续多久够响才算真的在说话 */
const BARGE_MS = 360

export function useRecorder({ onDone, onError, onSpeechStart }: Options): Recorder {
  const [recording, setRecording] = useState(false)
  const [level, setLevel] = useState(0)

  const ctxRef = useRef<AudioContext | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const procRef = useRef<ScriptProcessorNode | null>(null)
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const muteRef = useRef<GainNode | null>(null)
  const chunksRef = useRef<Float32Array[]>([])
  const startedAtRef = useRef(0)
  const lastLoudRef = useRef(0)
  const speechRef = useRef(false)
  const timerRef = useRef<number | null>(null)
  const levelRef = useRef(0)
  const activeRef = useRef(false)
  const startingRef = useRef(false)
  /** 取消/卸载时递增，让仍在 await 的 start() 放弃继续 */
  const generationRef = useRef(0)
  const modeRef = useRef<RecorderMode>('listen')
  const bargeMsRef = useRef(0)
  const bargeFiredRef = useRef(false)
  /** 朗读期间测到的「喇叭漏音」电平，用来动态抬高打断门槛 */
  const bleedRef = useRef(0)
  const monitorAtRef = useRef(0)
  const speechStartCb = useRef(onSpeechStart)
  speechStartCb.current = onSpeechStart

  const teardown = useCallback(() => {
    generationRef.current += 1
    activeRef.current = false
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    try {
      procRef.current?.disconnect()
      sourceRef.current?.disconnect()
      muteRef.current?.disconnect()
    } catch {
      /* ignore */
    }
    procRef.current = null
    sourceRef.current = null
    muteRef.current = null
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop())
    } catch {
      /* ignore */
    }
    streamRef.current = null
    const ctx = ctxRef.current
    ctxRef.current = null
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined)
  }, [])

  const reset = useCallback(() => {
    chunksRef.current = []
    startedAtRef.current = performance.now()
    lastLoudRef.current = performance.now()
    speechRef.current = false
    bargeMsRef.current = 0
    bargeFiredRef.current = false
    bleedRef.current = 0
    monitorAtRef.current = performance.now()
    levelRef.current = 0
  }, [])

  const snapshot = useCallback((seconds = 2.4): ArrayBuffer | null => {
    const ctx = ctxRef.current
    const chunks = chunksRef.current
    if (!ctx || !chunks.length) return null
    const rate = ctx.sampleRate
    const total = chunks.reduce((n, c) => n + c.length, 0)
    const need = Math.min(total, Math.floor(rate * seconds))
    if (need < rate * 0.2) return null
    const out = new Float32Array(need)
    let offset = need
    for (let i = chunks.length - 1; i >= 0 && offset > 0; i--) {
      const c = chunks[i]
      const take = Math.min(c.length, offset)
      out.set(c.subarray(c.length - take), offset - take)
      offset -= take
    }
    return encodeWav(out, rate)
  }, [])

  const finish = useCallback(
    (cancelled: boolean) => {
      if (!activeRef.current) return
      const chunks = chunksRef.current
      const ctx = ctxRef.current
      const sampleRate = ctx?.sampleRate ?? 48000
      const seconds = (performance.now() - startedAtRef.current) / 1000
      activeRef.current = false
      setRecording(false)
      setLevel(0)
      teardown()

      if (cancelled) return
      const total = chunks.reduce((n, c) => n + c.length, 0)
      if (total < sampleRate * 0.25) {
        onError('没听到声音，再试一次？')
        return
      }
      const merged = new Float32Array(total)
      let offset = 0
      for (const chunk of chunks) {
        merged.set(chunk, offset)
        offset += chunk.length
      }
      onDone(encodeWav(merged, sampleRate), seconds)
    },
    [onDone, onError, teardown]
  )

  const start = useCallback(
    async (mode: RecorderMode = 'listen') => {
      if (activeRef.current) {
        modeRef.current = mode
        reset()
        return
      }
      if (startingRef.current) return
      startingRef.current = true
      const generation = ++generationRef.current
      let localStream: MediaStream | null = null
      let localCtx: AudioContext | null = null
      const releaseLocal = (): void => {
        try {
          localStream?.getTracks().forEach((t) => t.stop())
        } catch {
          /* ignore */
        }
        try {
          if (localCtx && localCtx.state !== 'closed') void localCtx.close().catch(() => undefined)
        } catch {
          /* ignore */
        }
        localStream = null
        localCtx = null
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        })
        localStream = stream
        if (generation !== generationRef.current) {
          releaseLocal()
          return
        }
        const ctx = new AudioContext()
        localCtx = ctx
        await ctx.resume()
        if (generation !== generationRef.current) {
          releaseLocal()
          return
        }
        // 从这里开始所有 await 都结束了，再把资源交给 refs / teardown 管理
        ctxRef.current = ctx
        streamRef.current = stream
        localStream = null
        localCtx = null
        const source = ctx.createMediaStreamSource(stream)
        const proc = ctx.createScriptProcessor(4096, 1, 1)
        const mute = ctx.createGain()
        mute.gain.value = 0

        source.connect(proc)
        proc.connect(mute)
        mute.connect(ctx.destination)

        proc.onaudioprocess = (e) => {
          if (!activeRef.current) return
          const data = e.inputBuffer.getChannelData(0)
          chunksRef.current.push(new Float32Array(data))
          let sum = 0
          for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
          const rms = Math.sqrt(sum / data.length)
          if (rms > levelRef.current) levelRef.current = rms

          if (modeRef.current === 'monitor') {
            // 前 700ms 先量一下喇叭漏到麦克风里的底噪，之后要求明显高于它才算插话
            if (performance.now() - monitorAtRef.current < 700) {
              bleedRef.current = Math.max(bleedRef.current * 0.92, rms)
            }
            const gate = Math.max(BARGE_LEVEL, bleedRef.current * 2.0)
            if (rms > gate) lastLoudRef.current = performance.now()
          } else if (rms > VOICE_LEVEL) {
            speechRef.current = true
            lastLoudRef.current = performance.now()
          }
        }

        sourceRef.current = source
        procRef.current = proc
        muteRef.current = mute
        modeRef.current = mode
        chunksRef.current = []
        startedAtRef.current = performance.now()
        lastLoudRef.current = performance.now()
        speechRef.current = false
        bargeMsRef.current = 0
        bargeFiredRef.current = false
        levelRef.current = 0
        activeRef.current = true
        setRecording(true)

        timerRef.current = window.setInterval(() => {
          if (!activeRef.current) return
          setLevel(Math.min(1, levelRef.current * 6))
          levelRef.current = 0
          const now = performance.now()
          const elapsed = (now - startedAtRef.current) / 1000
          const silentFor = now - lastLoudRef.current

          if (modeRef.current === 'monitor') {
            // 朗读期间：只关心「用户是不是开口了」；开头 600ms 先别急着判定
            const armed = now - monitorAtRef.current > 600
            if (armed && silentFor < 160) bargeMsRef.current += 120
            else bargeMsRef.current = Math.max(0, bargeMsRef.current - 240)
            if (bargeMsRef.current >= BARGE_MS && !bargeFiredRef.current) {
              bargeFiredRef.current = true
              speechStartCb.current?.()
            }
            if (elapsed > 120) reset()
            return
          }

          if (elapsed >= MAX_SECONDS) {
            finish(false)
          } else if (speechRef.current && silentFor > SILENCE_MS) {
            finish(false)
          } else if (!speechRef.current && elapsed > 8) {
            finish(true)
            onError('没听到声音，再试一次？')
          }
        }, 120)
      } catch (err) {
        releaseLocal()
        if (generation !== generationRef.current) return
        teardown()
        startingRef.current = false
        const message = err instanceof Error ? err.message : String(err)
        onError(
          /NotAllowed|Permission/i.test(message)
            ? '麦克风没被允许，去 系统设置 → 隐私与安全性 → 麦克风 打开「知了」'
          : `打不开麦克风：${message}`
        )
      } finally {
        if (generation === generationRef.current) startingRef.current = false
      }
    },
    [finish, onError, reset, teardown]
  )

  const stop = useCallback(() => {
    if (!activeRef.current) {
      // 还在等 getUserMedia 时被取消：让待完成的那次 start 作废
      startingRef.current = false
      generationRef.current += 1
      return
    }
    finish(false)
  }, [finish])
  const cancel = useCallback(() => {
    if (!activeRef.current) {
      startingRef.current = false
      generationRef.current += 1
      return
    }
    finish(true)
  }, [finish])
  const setMode = useCallback((m: RecorderMode) => {
    modeRef.current = m
    bargeMsRef.current = 0
    bargeFiredRef.current = false
    bleedRef.current = 0
    monitorAtRef.current = performance.now()
  }, [])

  useEffect(() => () => teardown(), [teardown])

  return { recording, level, start, stop, cancel, reset, setMode, snapshot }
}
