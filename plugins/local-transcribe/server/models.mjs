// tinyasr 模型目录与本机模型下载。
//
// 模型不随能力包分发：插件安装目录有 50 MiB 上限，而单个中文模型解压后约 50 MB。
// 首次转写时按需下载到 ${PLUGIN_DATA}/models，之后完全离线使用。

import { createWriteStream } from 'node:fs'
import { chmod, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { createGunzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { randomBytes } from 'node:crypto'

export const TINYASR_COMMIT = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84'
export const DEFAULT_MODEL_BASE = `https://raw.githubusercontent.com/dkaraush/tinyasr/${TINYASR_COMMIT}/models`

/** 与 tinyasr 仓库 models/ 目录对应的模型分组。只列出需要的语种；-en- 分组里重复的 en 不重复映射。 */
export const MODEL_GROUPS = [
  { file: 'am.tzf', languages: ['am'] },
  { file: 'ar.tzf', languages: ['ar'] },
  { file: 'be.tzf', languages: ['be'] },
  { file: 'bg-sr-hr-bs-sl-mk.tzf', languages: ['bg', 'sr', 'hr', 'bs', 'sl', 'mk'] },
  { file: 'bn.tzf', languages: ['bn'] },
  { file: 'el.tzf', languages: ['el'] },
  { file: 'en-es-it-pt.tzf', languages: ['en', 'es', 'it', 'pt'] },
  { file: 'en-km.tzf', languages: ['km'] },
  { file: 'en-ru-uk.tzf', languages: ['ru', 'uk'] },
  { file: 'fa.tzf', languages: ['fa'] },
  { file: 'fr-de.tzf', languages: ['fr', 'de'] },
  { file: 'gu-bn-pa-si-or-as.tzf', languages: ['gu', 'pa', 'si', 'or', 'as'] },
  { file: 'he.tzf', languages: ['he'] },
  { file: 'hi-mr-ur.tzf', languages: ['hi', 'mr', 'ur'] },
  { file: 'hu-fi-et.tzf', languages: ['hu', 'fi', 'et'] },
  { file: 'id-ms.tzf', languages: ['id', 'ms'] },
  { file: 'ja.tzf', languages: ['ja'] },
  { file: 'ka-hy.tzf', languages: ['ka', 'hy'] },
  { file: 'kk-ky.tzf', languages: ['kk', 'ky'] },
  { file: 'ko.tzf', languages: ['ko'] },
  { file: 'ku.tzf', languages: ['ku'] },
  { file: 'lt-lv.tzf', languages: ['lt', 'lv'] },
  { file: 'mn.tzf', languages: ['mn'] },
  { file: 'my.tzf', languages: ['my'] },
  { file: 'nl-sv-no-da-is-af.tzf', languages: ['nl', 'sv', 'no', 'da', 'is', 'af'] },
  { file: 'pl-cs-sk.tzf', languages: ['pl', 'cs', 'sk'] },
  { file: 'ro-sq.tzf', languages: ['ro', 'sq'] },
  { file: 'ta-te-kn-ml.tzf', languages: ['ta', 'te', 'kn', 'ml'] },
  { file: 'tg.tzf', languages: ['tg'] },
  { file: 'th-lo.tzf', languages: ['th', 'lo'] },
  { file: 'tr-az.tzf', languages: ['tr', 'az'] },
  { file: 'tt-ba.tzf', languages: ['tt', 'ba'] },
  { file: 'uz.tzf', languages: ['uz'] },
  { file: 'vi.tzf', languages: ['vi'] },
  { file: 'yue.tzf', languages: ['yue'] },
  { file: 'zh.tzf', languages: ['zh'] }
]

export const LANGUAGE_MODEL = new Map()
for (const group of MODEL_GROUPS) {
  for (const language of group.languages) {
    if (LANGUAGE_MODEL.has(language)) throw new Error(`模型目录里语种重复：${language}`)
    LANGUAGE_MODEL.set(language, group.file)
  }
}

export const SUPPORTED_LANGUAGES = [...LANGUAGE_MODEL.keys()].sort()

export const VAD_FILE = 'silero_vad.onnx'
export const LID_FILE = 'tinylid.bin'

export function normalizeLanguage(value) {
  if (value === undefined || value === null || value === '') return 'auto'
  const normalized = String(value).trim().toLowerCase().replace(/_/g, '-')
  if (normalized === 'auto' || normalized === '自动') return 'auto'
  return normalized.split('-')[0]
}

export function modelFileForLanguage(language) {
  const file = LANGUAGE_MODEL.get(normalizeLanguage(language))
  if (!file) {
    throw new Error(
      `暂不支持语种「${language}」。可用语种：${SUPPORTED_LANGUAGES.join(', ')}。传 auto 让插件自动检测。`
    )
  }
  return file
}

async function fileSize(file) {
  try {
    const info = await stat(file)
    return info.isFile() ? info.size : 0
  } catch {
    return 0
  }
}

export class ModelStore {
  constructor({ dir, baseUrl, log = () => {} }) {
    this.dir = dir
    this.baseUrl = baseUrl || DEFAULT_MODEL_BASE
    this.log = log
  }

  path(file) {
    return path.join(this.dir, file)
  }

  /** 清理上次下载中断留下的临时文件。 */
  async cleanupPartials() {
    let names = []
    try {
      names = await readdir(this.dir)
    } catch {
      return
    }
    for (const name of names) {
      if (name.startsWith('.') && name.endsWith('.part')) {
        await rm(path.join(this.dir, name), { force: true }).catch(() => {})
      }
    }
  }

  async isInstalled(file) {
    return (await fileSize(this.path(file))) > 0
  }

  async status() {
    const installedModels = []
    for (const group of MODEL_GROUPS) {
      if (await this.isInstalled(group.file)) installedModels.push(group.file)
    }
    return {
      modelDir: this.dir,
      modelBase: this.baseUrl,
      installedModels,
      autoDetectReady: (await this.isInstalled(VAD_FILE)) && (await this.isInstalled(LID_FILE)),
      vadReady: await this.isInstalled(VAD_FILE)
    }
  }

  /**
   * 下载并解压一个模型文件。文件已存在时直接返回。
   * @param {string} file 模型文件名，例如 zh.tzf
   * @param {(progress: number) => void} [onProgress] 压缩包的下载进度 0..1
   */
  async ensure(file, onProgress) {
    const target = this.path(file)
    if ((await fileSize(target)) > 0) {
      onProgress?.(1)
      return target
    }
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const url = `${this.baseUrl}/${file}.gz`
    const temp = path.join(this.dir, `.${file}.${process.pid}.${randomBytes(4).toString('hex')}.part`)
    this.log(`下载模型 ${file} <- ${url}`)
    try {
      let response
      try {
        response = await fetch(url, { redirect: 'follow' })
      } catch (error) {
        throw new Error(
          `无法下载模型 ${file}：${error instanceof Error ? error.message : String(error)}。` +
            '首次转写需要联网下载模型；如果当前网络访问 GitHub 困难，可以在 MCP 配置里设置 LOCAL_TRANSCRIBE_MODEL_BASE 为镜像地址。'
        )
      }
      if (!response.ok || !response.body) {
        throw new Error(
          `下载模型 ${file} 失败：HTTP ${response.status} ${response.statusText || ''}。` +
            '请检查网络，或设置 LOCAL_TRANSCRIBE_MODEL_BASE 后重试。'
        )
      }
      const total = Number(response.headers.get('content-length')) || 0
      let loaded = 0
      let lastReport = 0
      const counter = new Transform({
        transform(chunk, _encoding, callback) {
          loaded += chunk.length
          const now = Date.now()
          if (total > 0 && now - lastReport > 200) {
            lastReport = now
            onProgress?.(Math.min(1, loaded / total))
          }
          callback(null, chunk)
        }
      })
      await pipeline(
        Readable.fromWeb(response.body),
        counter,
        createGunzip(),
        createWriteStream(temp, { mode: 0o600 })
      )
      if ((await fileSize(temp)) === 0) throw new Error(`下载的模型 ${file} 是空文件`)
      await rename(temp, target)
      await chmod(target, 0o600)
      onProgress?.(1)
      return target
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
  }

  /** 基础模型：Silero VAD，以及用于自动语种识别的 tinylid。 */
  async ensureBase({ withLid }, onProgress) {
    const files = withLid ? [VAD_FILE, LID_FILE] : [VAD_FILE]
    for (let index = 0; index < files.length; index++) {
      const file = files[index]
      await this.ensure(file, (progress) => onProgress?.(file, progress, index, files.length))
    }
  }

  async ensureForLanguage(language, onProgress) {
    const file = modelFileForLanguage(language)
    await this.ensure(file, (progress) => onProgress?.(file, progress, 0, 1))
    return file
  }
}
