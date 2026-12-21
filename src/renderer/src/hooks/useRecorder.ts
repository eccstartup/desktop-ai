import { useCallback, useEffect, useRef, useState } from 'react'
import { encodeWav } from '../lib/wav'

export type RecorderMode = 'listen' | 'monitor' | 'stream'

export interface RecorderModeOptions {
  /**
   * monitor 模式下是否正在外放朗读。
   * true：门槛要随喇叭漏音抬高；false：只是等用户开口（思考/等回答时），门槛可以低一些。
   */
  echo?: boolean
}

interface Options {
  onDone: (wav: ArrayBuffer, seconds: number) => void
  onError: (message: string) => void
  /** 监听到有人开口（用于「打电话」里打断朗读 / 思考） */
  onSpeechStart?: () => void
  /** stream 模式下的 16kHz / 16bit / 单声道 PCM 分片（40ms 一块） */
  onPcm?: (chunk: ArrayBuffer) => void
}

export interface Recorder {
  recording: boolean
  level: number
  start: (mode?: RecorderMode, options?: RecorderModeOptions) => Promise<void>
  stop: () => void
  cancel: () => void
  /** 丢掉已经攒下的音频，从当下重新开始 */
  reset: () => void
  /**
   * 朗读/思考中被用户开口打断时调用：
   * 把开口前后最近几秒留作这一轮的开头，并切回收音，等用户说完再整段提交给 ASR。
   * 这样用户不用因为被打断而重说一遍。
   */
  captureBarge: (seconds?: number) => void
  /** 把最近 N 秒音频打成一个 WAV，用来做「是否真的在说话」的确认 */
  snapshot: (seconds?: number) => ArrayBuffer | null
  setMode: (mode: RecorderMode, options?: RecorderModeOptions) => void
  /** 当前（或正在启动的）监听模式是否按外放阈值；不在 monitor 时为 null */
  monitorEcho: () => boolean | null
}

const MAX_SECONDS = 90
const SILENCE_MS = 1300
/** 一直没人说话多久后放弃（通话里多等一会儿，别刚挂起就断线） */
const NO_SPEECH_SECONDS = 20
/** 正常说话的门槛 */
const VOICE_LEVEL = 0.012
/** 朗读期间判断「用户插话」的门槛，要明显高于喇叭漏音 */
const BARGE_LEVEL = 0.035
/** 思考/等回答期间没有外放，门槛可以接近正常说话 */
const THINK_BARGE_LEVEL = 0.018
/** 连续多久够响才算真的在说话 */
const BARGE_MS = 240
/** 换模式后先等一小会儿，避开刚切换时的电平抖动 */
const BARGE_ARM_MS = 320
/** 实时语音发送给模型的音频分片：16kHz 下 40ms = 640 个采样 */
const STREAM_CHUNK_SAMPLES = 640

export function useRecorder({ onDone, onError, onSpeechStart, onPcm }: Options): Recorder {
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
  const echoRef = useRef(false)
  const bargeMsRef = useRef(0)
  const bargeFiredRef = useRef(false)
  /** 朗读期间测到的「喇叭漏音」电平，用来动态抬高打断门槛 */
  const bleedRef = useRef(0)
  const bleedAtRef = useRef(0)
  const monitorAtRef = useRef(0)
  /** 这一轮开口的大致起点，用来只保留开口前后的音频，避免把上一句朗读也塞给 ASR */
  const speechOnsetRef = useRef(0)
  const pcmCarryRef = useRef(new Float32Array(0))
  const pcmCbRef = useRef(onPcm)
  pcmCbRef.current = onPcm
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
    bleedAtRef.current = performance.now()
    monitorAtRef.current = performance.now()
    speechOnsetRef.current = 0
    pcmCarryRef.current = new Float32Array(0)
    levelRef.current = 0
  }, [])

  const captureBarge = useCallback((seconds = 2.6) => {
    if (!activeRef.current) return
    const ctx = ctxRef.current
    if (!ctx) return
    const rate = ctx.sampleRate
    const chunks = chunksRef.current
    const total = chunks.reduce((n, c) => n + c.length, 0)
    const now = performance.now()
    // 只留开口前一小段 + 已经说出的部分，别把上一句朗读（可能漏进麦克风）也送去 ASR
    const sinceOnset = speechOnsetRef.current > 0 ? Math.max(0, now - speechOnsetRef.current) : 0
    const windowMs = Math.min(
      seconds * 1000,
      speechOnsetRef.current > 0 ? Math.max(500, sinceOnset + 250) : 900
    )
    const need = Math.min(total, Math.floor((rate * windowMs) / 1000))
    if (need > 0) {
      const out = new Float32Array(need)
      let offset = need
      for (let i = chunks.length - 1; i >= 0 && offset > 0; i--) {
        const c = chunks[i]
        const take = Math.min(c.length, offset)
        out.set(c.subarray(c.length - take), offset - take)
        offset -= take
      }
      chunksRef.current = [out]
    } else {
      chunksRef.current = []
    }
    startedAtRef.current = now
    lastLoudRef.current = now
    speechRef.current = true
    modeRef.current = 'listen'
    echoRef.current = false
    bargeMsRef.current = 0
    bargeFiredRef.current = false
    bleedRef.current = 0
    bleedAtRef.current = now
    monitorAtRef.current = now
    speechOnsetRef.current = 0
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
    async (mode: RecorderMode = 'listen', options?: RecorderModeOptions) => {
      // 即使还在等麦克风权限 / 音频上下文，也先记住最新请求的模式和阈值
      modeRef.current = mode
      echoRef.current = mode === 'monitor' ? (options?.echo ?? true) : false
      if (activeRef.current) {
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
        // 实时语音链路直接从 16kHz 采样，省掉自己重采样
        const ctx =
          modeRef.current === 'stream'
            ? new AudioContext({ sampleRate: 16000 })
            : new AudioContext()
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
        const proc = ctx.createScriptProcessor(
          modeRef.current === 'stream' ? 1024 : 4096,
          1,
          1
        )
        const mute = ctx.createGain()
        mute.gain.value = 0

        source.connect(proc)
        proc.connect(mute)
        mute.connect(ctx.destination)

        proc.onaudioprocess = (e) => {
          if (!activeRef.current) return
          const data = e.inputBuffer.getChannelData(0)
          if (modeRef.current !== 'stream') chunksRef.current.push(new Float32Array(data))
          let sum = 0
          for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
          const rms = Math.sqrt(sum / data.length)
          if (rms > levelRef.current) levelRef.current = rms

          if (modeRef.current === 'stream') {
            // 攒够 40ms 就送一块给主进程
            const carry = pcmCarryRef.current
            const merged = new Float32Array(carry.length + data.length)
            merged.set(carry)
            merged.set(data, carry.length)
            let offset = 0
            while (merged.length - offset >= STREAM_CHUNK_SAMPLES) {
              const out = new Int16Array(STREAM_CHUNK_SAMPLES)
              for (let i = 0; i < STREAM_CHUNK_SAMPLES; i++) {
                const s = Math.max(-1, Math.min(1, merged[offset + i]))
                out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
              }
              pcmCbRef.current?.(out.buffer)
              offset += STREAM_CHUNK_SAMPLES
            }
            pcmCarryRef.current = merged.slice(offset)
            return
          }

          if (modeRef.current === 'monitor') {
            const now = performance.now()
            if (echoRef.current) {
              // 前 700ms 先量一下喇叭漏到麦克风里的底噪，之后要求明显高于它才算插话
              if (now - bleedAtRef.current < 700) {
                bleedRef.current = Math.max(bleedRef.current * 0.92, rms)
              }
              const gate = Math.max(BARGE_LEVEL, bleedRef.current * 2.0)
              if (rms > gate) {
                if (now - lastLoudRef.current > 240) speechOnsetRef.current = now
                lastLoudRef.current = now
              }
            } else if (rms > THINK_BARGE_LEVEL) {
              // 还没开始朗读（思考/等回答），没有喇叭漏音，用正常说话的门槛
              if (now - lastLoudRef.current > 240) speechOnsetRef.current = now
              lastLoudRef.current = now
            }
          } else if (rms > VOICE_LEVEL) {
            speechRef.current = true
            lastLoudRef.current = performance.now()
          }
        }

        sourceRef.current = source
        procRef.current = proc
        muteRef.current = mute
        chunksRef.current = []
        startedAtRef.current = performance.now()
        lastLoudRef.current = performance.now()
        speechRef.current = false
        bargeMsRef.current = 0
        bargeFiredRef.current = false
        speechOnsetRef.current = 0
        pcmCarryRef.current = new Float32Array(0)
        monitorAtRef.current = performance.now()
        bleedAtRef.current = performance.now()
        bleedRef.current = 0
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
            // 朗读/思考期间：只关心「用户是不是开口了」；换模式后先等一小会儿
            const armed = now - monitorAtRef.current > BARGE_ARM_MS
            if (armed && silentFor < 160) bargeMsRef.current += 120
            else bargeMsRef.current = Math.max(0, bargeMsRef.current - 240)
            if (bargeMsRef.current >= BARGE_MS && !bargeFiredRef.current) {
              bargeFiredRef.current = true
              speechStartCb.current?.()
            }
            if (elapsed > 120) reset()
            return
          }
          if (modeRef.current === 'stream') return

          if (elapsed >= MAX_SECONDS) {
            finish(false)
          } else if (speechRef.current && silentFor > SILENCE_MS) {
            finish(false)
          } else if (!speechRef.current && elapsed > NO_SPEECH_SECONDS) {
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
  const setMode = useCallback((m: RecorderMode, options?: RecorderModeOptions) => {
    const wasMonitor = modeRef.current === 'monitor'
    modeRef.current = m
    echoRef.current = m === 'monitor' ? (options?.echo ?? true) : false
    // 从「思考监听」切到「朗读监听」时不要丢掉正在进行的开口检测
    if (!wasMonitor || m !== 'monitor') {
      bargeMsRef.current = 0
      bargeFiredRef.current = false
      monitorAtRef.current = performance.now()
      speechOnsetRef.current = 0
    }
    // 外放底噪重新量
    bleedRef.current = 0
    bleedAtRef.current = performance.now()
  }, [])
  const monitorEcho = useCallback(
    (): boolean | null => (modeRef.current === 'monitor' ? echoRef.current : null),
    []
  )

  useEffect(() => () => teardown(), [teardown])

  return {
    recording,
    level,
    start,
    stop,
    cancel,
    reset,
    captureBarge,
    setMode,
    snapshot,
    monitorEcho
  }
}
