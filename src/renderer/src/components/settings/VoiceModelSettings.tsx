import { useCallback, useEffect, useState } from 'react'
import type { ConfigInfo } from '../../../../shared/config'
import type { Settings } from '../../../../shared/types'
import { settingsTarget } from '../../../../shared/settings-registry'
import {
  REALTIME_PROVIDER_ID,
  type RealtimeConnectionPatch,
  type RealtimeVoiceInfo,
  type VoiceRealtimeConfig
} from '../../../../shared/realtime'
import { Toggle } from './controls'
import { fallbackPlatform, usePlatformInfo } from '../../hooks/usePlatform'

interface Props {
  settings: Settings
  patch: (patch: Partial<Settings>) => Promise<void>
  onNote: (text: string) => void
}

const VOICE_ROLES = [
  { id: 'asr', label: '语音识别服务', description: '把语音转写成文字。' },
  { id: 'tts', label: '语音合成服务', description: '使用在线引擎朗读时提供语音。' }
] as const

export function VoiceModelSettings({ settings, patch, onNote }: Props) {
  const platform = usePlatformInfo()
  const isWindows = (platform?.platform ?? fallbackPlatform()) === 'windows'
  const [config, setConfig] = useState<ConfigInfo | null>(null)
  const [saving, setSaving] = useState(false)

  const loadConfig = useCallback(async (): Promise<void> => {
    setConfig(await window.zhiliao.configInfo())
  }, [])

  useEffect(() => {
    void loadConfig().catch(() => onNote('无法读取语音服务配置'))
  }, [loadConfig, onNote])

  const saveProvider = async (id: 'asr' | 'tts', provider: string): Promise<void> => {
    setSaving(true)
    try {
      const result = await window.zhiliao.saveConfig({ models: { roles: { [id]: provider } } })
      if (result.ok) {
        await loadConfig()
        onNote('语音服务已更新')
      } else {
        onNote(result.error ?? '保存失败')
      }
    } catch {
      onNote('保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <RealtimeModelSettings onNote={onNote} />
      <section className="sec">
        <h2>普通语音</h2>
        {config && VOICE_ROLES.map(({ id, label, description }) => (
          <label className="row" key={id}>
            <span className="row-main">
              <span className="row-label">{label}</span>
              <span className="row-desc">{description}</span>
            </span>
            <select
              className="select config-role-select"
              value={config.config.models.roles[id] ?? ''}
              disabled={saving}
              onChange={(event) => void saveProvider(id, event.target.value)}
            >
              <option value="">跟随默认</option>
              {Object.entries(config.config.models.providers).map(([key, provider]) => (
                <option key={key} value={key}>{provider.name ?? key}</option>
              ))}
            </select>
          </label>
        ))}
        <div className="row">
          <div className="row-main">
            <div className="row-label">朗读引擎</div>
            <div className="row-desc">
              {settings.ttsEngine === 'say'
                ? isWindows
                  ? 'Windows 系统语音：免费、离线'
                  : 'macOS 自带语音：免费、离线'
                : 'DeepSeek 语音：更像真人，约 ¥0.3/千字'}
            </div>
          </div>
          <select
            className="select"
            value={settings.ttsEngine}
            onChange={(e) => void patch({ ttsEngine: e.target.value as Settings['ttsEngine'] })}
          >
            <option value="say">{isWindows ? 'Windows 系统语音（免费）' : 'macOS 系统语音（免费）'}</option>
            <option value="deepseek">DeepSeek（更自然）</option>
          </select>
        </div>
        <div className="row row--flat">
          <button className="link" onClick={() => void window.zhiliao.openSettings(settingsTarget('appearance/voice'))}>
            调整音色、语速和自动朗读
          </button>
        </div>
      </section>
    </>
  )
}

function RealtimeModelSettings({ onNote }: Pick<Props, 'onNote'>) {
  const [realtime, setRealtime] = useState<RealtimeVoiceInfo | null>(null)
  const [rtKey, setRtKey] = useState('')
  const [rtWorkspace, setRtWorkspace] = useState('')
  const [rtVoice, setRtVoice] = useState('')

  const loadRealtime = useCallback(async () => {
    try {
      setRealtime(await window.zhiliao.realtimeInfo())
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void loadRealtime()
  }, [loadRealtime])

  const rtWorkspaceId = realtime?.workspaceId ?? ''
  const rtVoiceName = realtime?.config.voice ?? ''
  useEffect(() => {
    setRtWorkspace(rtWorkspaceId)
    setRtVoice(rtVoiceName)
  }, [rtWorkspaceId, rtVoiceName])

  const patchRealtime = async (
    p: Partial<VoiceRealtimeConfig>,
    note?: string
  ): Promise<void> => {
    const res = await window.zhiliao.saveConfig({ voiceRealtime: p })
    if (!res.ok) {
      onNote?.(res.error ?? '保存千问实时语音配置失败')
      return
    }
    await loadRealtime()
    if (note) onNote?.(note)
  }

  /** 地域（endpoint）和业务空间都写回 Connection Catalog 的 qwen-realtime connection。 */
  const configureRealtime = async (p: RealtimeConnectionPatch): Promise<boolean> => {
    const res = await window.zhiliao.configureRealtimeConnection(p)
    if (!res.ok) {
      onNote?.(res.error ?? '保存 routerplus 实时语音连接失败')
      return false
    }
    await loadRealtime()
    return true
  }

  const saveRealtimeKey = async (): Promise<void> => {
    const key = rtKey.trim()
    if (!key) {
      onNote?.('先粘贴一个千问AI平台 API Key')
      return
    }
    const res = await window.zhiliao.setProviderKey(REALTIME_PROVIDER_ID, key)
    if (!res.ok) {
      onNote?.(res.error ?? '保存失败')
      return
    }
    setRtKey('')
    await loadRealtime()
    onNote?.('千问实时语音 API Key 已保存到 routerplus Connection Catalog')
  }

  const rtModels = [...(realtime?.models ?? [])]
  if (realtime && realtime.config.model && !rtModels.includes(realtime.config.model)) {
    rtModels.unshift(realtime.config.model)
  }
  if (rtModels.length === 0) {
    rtModels.push(
      'qwen-audio-3.1-realtime-flash',
      'qwen-audio-3.1-realtime-plus',
      'qwen-audio-3.0-realtime-flash',
      'qwen-audio-3.0-realtime-plus'
    )
  }
  const endpointListed = Boolean(
    realtime?.endpointId && realtime.endpoints.some((item) => item.id === realtime.endpointId)
  )

  return (
    <section className="sec">
      <h2>实时语音（千问）</h2>
      <p className="row-desc">打电话时边生成边朗读，开口即可打断。未启用或连接失败时，继续使用普通语音。</p>
      {!realtime ? (
        <div className="row-desc">正在读取千问实时语音配置…</div>
      ) : (
        <>
          <div className="row">
            <div className="row-main">
              <div className="row-label">启用千问实时语音</div>
              <div className="row-desc">
                {realtime.config.enabled
                  ? `当前模型 ${realtime.config.model}`
                  : '关闭后仍可使用普通语音'}
              </div>
            </div>
            <Toggle
              value={realtime.config.enabled}
              onChange={(v) => void patchRealtime({ enabled: v })}
            />
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">
                routerplus 连接
                <span className={`pill ${realtime.ready ? 'pill--ok' : 'pill--warn'}`}>
                  {realtime.ready ? '已就绪' : '未就绪'}
                </span>
              </div>
              <div className="row-desc">
                {realtime.providerLabel
                  ? `${realtime.connectionId} · ${realtime.providerLabel} · ${realtime.endpointLabel || realtime.endpointId}`
                  : realtime.error ?? '还没有 qwen-realtime 连接'}
              </div>
            </div>
            {!realtime.providerLabel && (
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => void configureRealtime({})}
              >
                创建 qwen-realtime 连接
              </button>
            )}
          </div>
          {realtime.error && realtime.providerLabel && (
            <div className="row row--flat">
              <div className="row-desc">{realtime.error}</div>
            </div>
          )}
          <div className="row">
            <div className="row-main">
              <div className="row-label">
                千问AI平台 API Key
                <span className={`pill ${realtime.hasKey ? 'pill--ok' : 'pill--warn'}`}>
                  {realtime.hasKey ? '已保存' : '未设置'}
                </span>
              </div>
              <div className="row-desc">
                在 platform.qianwenai.com 的 API Keys 页面创建，保存到 routerplus Connection Catalog 的
                qwen-realtime connection 里
              </div>
            </div>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.openExternal('https://platform.qianwenai.com/home/api-keys')
              }
            >
              打开 API Keys
            </button>
          </div>
          <div className="key-row">
            <input
              className="input"
              type="password"
              placeholder={
                realtime.hasKey ? '已保存，粘贴新的可以覆盖' : 'sk-… / sk-ws-… / sk-sp-…'
              }
              value={rtKey}
              onChange={(e) => setRtKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveRealtimeKey()
              }}
            />
            <button className="btn btn--primary" onClick={() => void saveRealtimeKey()}>
              保存
            </button>
          </div>
          <details className="set-advanced">
            <summary>接入地域、模型与通话设置</summary>
            {realtime.endpoints.length > 0 && (
              <div className="row">
                <div className="row-main">
                  <div className="row-label">接入端点（地域）</div>
                  <div className="row-desc">
                    写在 Connection Catalog 的 qwen-realtime connection 上；API Key 和地域要对应
                  </div>
                </div>
                <select
                  className="select"
                  value={realtime.endpointId}
                  onChange={(e) => void configureRealtime({ endpoint: e.target.value })}
                >
                  {!endpointListed && realtime.endpointId && (
                    <option value={realtime.endpointId}>
                      {realtime.endpointLabel || realtime.endpointId}
                    </option>
                  )}
                  {realtime.endpoints.map((endpoint) => (
                    <option key={endpoint.id} value={endpoint.id}>
                      {endpoint.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="row">
              <div className="row-main">
                <div className="row-label">模型</div>
                <div className="row-desc">列表来自 routerplus 该 endpoint 的 example_models</div>
              </div>
              <select
                className="select"
                value={realtime.config.model}
                onChange={(e) => void patchRealtime({ model: e.target.value })}
              >
                {rtModels.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </div>
            <div className="row">
              <div className="row-main">
                <div className="row-label">轮次检测</div>
                <div className="row-desc">
                  smart_turn_v2 会把「嗯、啊」等附和声过滤掉，不容易误打断
                </div>
              </div>
              <select
                className="select"
                value={realtime.config.turnDetection}
                onChange={(e) =>
                  void patchRealtime({
                    turnDetection: e.target.value as VoiceRealtimeConfig['turnDetection']
                  })
                }
              >
                <option value="smart_turn_v2">smart_turn_v2（推荐）</option>
                <option value="server_vad">server_vad（声学 VAD）</option>
              </select>
            </div>
            <div className="row">
              <div className="row-main">
                <div className="row-label">业务空间 ID（可选）</div>
                <div className="row-desc">
                  写到 qwen-realtime connection 的 X-DashScope-WorkSpace 请求头；默认业务空间不用填
                </div>
              </div>
              <input
                className="input input--mini"
                value={rtWorkspace}
                placeholder="默认"
                onChange={(e) => setRtWorkspace(e.target.value)}
                onBlur={() => {
                  if (rtWorkspace.trim() !== realtime.workspaceId) {
                    void configureRealtime({ workspaceId: rtWorkspace.trim() }).then((ok) => {
                      if (ok) onNote?.('业务空间已保存到 routerplus Connection Catalog')
                    })
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
            </div>
            <div className="row">
              <div className="row-main">
                <div className="row-label">音色</div>
                <div className="row-desc">留空使用默认 longanqian_v3.1</div>
              </div>
              <input
                className="input input--mini"
                value={rtVoice}
                placeholder="longanqian_v3.1"
                onChange={(e) => setRtVoice(e.target.value)}
                onBlur={() => {
                  if (rtVoice.trim() !== realtime.config.voice) {
                    void patchRealtime({ voice: rtVoice.trim() }, '音色已保存')
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
            </div>
            {realtime.url && (
              <div className="row row--flat">
                <div className="row-main">
                  <div className="row-label">接入地址（routerplus 解析）</div>
                  <code className="code">{realtime.url}</code>
                </div>
              </div>
            )}
            <div className="row row--flat">
              <div className="row-desc">
                按量计费；外放时建议戴耳机，回声更少。端点 / 业务空间 / Key 的改动都写回 routerplus Connection Catalog，不进知了的 config.json。
              </div>
            </div>
          </details>
        </>
      )}
    </section>
  )
}
