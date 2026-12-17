import { evidenceStore } from './evidence'
import type { RuntimeHooks } from './hooks'
import type { LiveTask } from './runtime-types'
import { wrapExternal } from './runtime-utils'
import { cropImage } from './visual'

/** 证据回看钩子：历史截图/AX 与超长工具输出 artifact 只读访问。 */
export function buildEvidenceHooks(
  state: LiveTask
): Pick<RuntimeHooks, 'recallObservation' | 'readArtifact'> {
  return {
    recallObservation: async (evidenceId, region, scale) => {
      const r = evidenceStore.readObservation(state.task.id, evidenceId)
      if (!r.ok || !r.record) return { ok: false, content: '', error: r.error ?? '证据不存在' }
      const rec = r.record
      let image = r.image
      if (region && image && rec.map) {
        const map = rec.map as {
          pixelWidth?: number
          pixelHeight?: number
          screenWidth?: number
          screenHeight?: number
          originX?: number
          originY?: number
        }
        const pixelWidth = map.pixelWidth ?? 0
        const screenWidth = map.screenWidth ?? 0
        const pixelHeight = map.pixelHeight ?? 0
        const screenHeight = map.screenHeight ?? 0
        if (pixelWidth && pixelHeight && screenWidth && screenHeight) {
          const pxPerX = pixelWidth / Math.max(1, screenWidth)
          const pxPerY = pixelHeight / Math.max(1, screenHeight)
          const x = Math.max(
            0,
            Math.min(pixelWidth - 1, Math.round((region.x - (map.originX ?? 0)) * pxPerX))
          )
          const y = Math.max(
            0,
            Math.min(pixelHeight - 1, Math.round((region.y - (map.originY ?? 0)) * pxPerY))
          )
          const w = Math.max(1, Math.min(pixelWidth - x, Math.round(region.width * pxPerX)))
          const h = Math.max(1, Math.min(pixelHeight - y, Math.round(region.height * pxPerY)))
          const clipped = cropImage(
            image,
            { x, y, width: w, height: h },
            Math.max(1, Math.min(4, scale ?? 2))
          )
          if (clipped) image = clipped
        }
      }
      const header = `历史观察 ${rec.id}（${new Date(rec.createdAt).toLocaleString('zh-CN')}）\n应用：${rec.app ?? '未知'}${rec.title ? ` · 窗口：${rec.title}` : ''}\n注意：这是历史证据，不是当前界面；动作前仍需重新 observe。`
      return {
        ok: true,
        content: wrapExternal('历史观察', `${header}\n${rec.treeText.slice(0, 5000)}`),
        image
      }
    },
    readArtifact: async (artifactId, offset, maxChars) => {
      const r = evidenceStore.readArtifact(state.task.id, artifactId, offset, maxChars)
      if (!r.ok) return { ok: false, content: '', error: r.error }
      const more = r.nextOffset ? `\n（还有更多内容；下一次 offset=${r.nextOffset}）` : ''
      return {
        ok: true,
        content: wrapExternal('工具输出 artifact', `${r.content}${more}`)
      }
    }
  }
}
