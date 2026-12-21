/**
 * 把千问实时语音返回的 24kHz / 16bit / 单声道 PCM（base64）排队播放。
 * 一次打断就 stop()，立即清空已排好的音频。
 */
const SAMPLE_RATE = 24000

export class PcmPlayer {
  private ctx: AudioContext | null = null
  private sources = new Set<AudioBufferSourceNode>()
  private nextTime = 0

  /** 在用户手势里调用，确保 AudioContext 能出声 */
  async ensure(): Promise<void> {
    if (!this.ctx) this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
    if (this.ctx.state === 'suspended') await this.ctx.resume()
  }

  pushBase64(base64: string): void {
    const ctx = this.ctx
    if (!ctx) return
    let bytes: Uint8Array
    try {
      const binary = atob(base64)
      bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    } catch {
      return
    }
    const samples = Math.floor(bytes.length / 2)
    if (!samples) return

    const buffer = ctx.createBuffer(1, samples, SAMPLE_RATE)
    const channel = buffer.getChannelData(0)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let i = 0; i < samples; i++) {
      channel[i] = view.getInt16(i * 2, true) / 32768
    }

    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    // 留一点提前量，避免几个包之间因为解码/调度抖动出现咔哒声
    const startAt = Math.max(ctx.currentTime + 0.06, this.nextTime)
    source.start(startAt)
    this.nextTime = startAt + buffer.duration
    this.sources.add(source)
    source.onended = () => {
      this.sources.delete(source)
    }
  }

  stop(): void {
    for (const source of this.sources) {
      try {
        source.stop()
      } catch {
        /* 已经播完 */
      }
    }
    this.sources.clear()
    this.nextTime = 0
  }

  get playing(): boolean {
    return this.sources.size > 0
  }

  close(): void {
    this.stop()
    const ctx = this.ctx
    this.ctx = null
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined)
  }
}
