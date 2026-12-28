/**
 * AudioWorklet：把麦克风 / 电脑声音混成 16 kHz、单声道、16 bit 小端 PCM。
 * 每 200 ms（3200 个采样点）发回主线程一个 ArrayBuffer，主线程再按 seq 发给本地服务。
 */
const TARGET_RATE = 16000
const CHUNK_SAMPLES = 3200

class PcmRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = []
    this.port.onmessage = (event) => {
      if (event.data?.type === 'flush') {
        this.flush()
        this.port.postMessage({ type: 'flushed' })
      }
    }
  }

  process(inputs) {
    const input = inputs[0]
    if (!input || !input.length) return true
    const channels = input.length
    const frames = input[0]?.length ?? 0
    for (let frame = 0; frame < frames; frame++) {
      let mixed = 0
      for (let channel = 0; channel < channels; channel++) mixed += input[channel][frame] ?? 0
      this.samples.push(mixed / channels)
    }
    while (this.samples.length >= CHUNK_SAMPLES) this.emit(CHUNK_SAMPLES, false)
    return true
  }

  emit(count, final) {
    if (!count) return
    const floats = this.samples.splice(0, count)
    const pcm = new Int16Array(floats.length)
    for (let i = 0; i < floats.length; i++) {
      const sample = Math.max(-1, Math.min(1, floats[i]))
      pcm[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff)
    }
    this.port.postMessage({ type: 'pcm', buffer: pcm.buffer, final: Boolean(final) }, [pcm.buffer])
  }

  flush() {
    if (this.samples.length) this.emit(this.samples.length, true)
  }
}

registerProcessor('pcm-recorder', PcmRecorderProcessor)
