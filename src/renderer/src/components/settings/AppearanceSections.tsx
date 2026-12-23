import { useCallback, useEffect, useState } from 'react'
import type { AnswerMode, Settings, VoiceInfo } from '../../../../shared/types'
import {
  REALTIME_PROVIDER_ID,
  type RealtimeConnectionPatch,
  type RealtimeVoiceInfo,
  type VoiceRealtimeConfig
} from '../../../../shared/realtime'
import { Toggle } from './controls'
import { WINDOWS_SHORTCUTS } from '../../../../shared/platform'
import { fallbackDesktopUnit, fallbackPlatform, usePlatformInfo } from '../../hooks/usePlatform'

interface BaseProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote?: (text: string) => void
}

const MODES: Array<{ key: AnswerMode; label: string; desc: string }> = [
  { key: 'quick', label: '秒懂', desc: '120 字以内，带一个类比' },
  { key: 'explain', label: '展开', desc: '结论 → 是什么 → 比方 → 例子' },
  { key: 'expand', label: '往外挖', desc: '前置概念、相邻概念、延伸方向' }
]

export function DesktopSettings({ settings, patch }: BaseProps) {
  const platform = usePlatformInfo()
  const isWindows = (platform?.platform ?? fallbackPlatform()) === 'windows'
  return (
    <section className="sec">
      <h2>{isWindows ? '桌面与托盘' : '桌面与菜单栏'}</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">置顶强度</div>
          <div className="row-desc">「强置顶」能浮在全屏应用之上</div>
        </div>
        <select
          className="select"
          value={settings.topLevel}
          onChange={(e) => void patch({ topLevel: e.target.value as Settings['topLevel'] })}
        >
          <option value="floating">温和置顶</option>
          <option value="screen-saver">强置顶（含全屏）</option>
        </select>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">小球大小</div>
          <div className="row-desc">{settings.orbSize} px</div>
        </div>
        <input
          className="range"
          type="range"
          min={72}
          max={140}
          step={4}
          value={settings.orbSize}
          onChange={(e) => void patch({ orbSize: Number(e.target.value) })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">开机自启</div>
          <div className="row-desc">登录后自动在屏幕顶端待命</div>
        </div>
        <Toggle value={settings.openAtLogin} onChange={(v) => void patch({ openAtLogin: v })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">{isWindows ? '托盘图标' : '菜单栏图标'}</div>
          <div className="row-desc">{isWindows ? '显示后可以从托盘快速提问' : '显示后可以从菜单栏快速提问'}</div>
        </div>
        <Toggle value={settings.showTray} onChange={(v) => void patch({ showTray: v })} />
      </div>
    </section>
  )
}

export function AnswerSettings({ settings, patch }: BaseProps) {
  return (
    <section className="sec">
      <h2>默认回答方式</h2>
      <div className="mode-cards">
        {MODES.map((m) => (
          <button
            key={m.key}
            className={`mode-card ${settings.mode === m.key ? 'mode-card--on' : ''}`}
            onClick={() => void patch({ mode: m.key })}
          >
            <strong>{m.label}</strong>
            <span>{m.desc}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

export function GreetingCardSettings({ settings, patch }: BaseProps) {
  const g = settings.greeting
  return (
    <section className="sec">
      <h2>招呼卡</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">启用招呼卡</div>
          <div className="row-desc">在左上 / 右上角弹出小卡片，打招呼、提示新消息，点一下就能问我</div>
        </div>
        <Toggle value={g.enabled} onChange={(v) => void patch({ greeting: { ...g, enabled: v } })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">出现位置</div>
          <div className="row-desc">默认在右上角、宠物左侧，避免挡住宠物</div>
        </div>
        <select
          className="select"
          value={g.position}
          onChange={(e) =>
            void patch({ greeting: { ...g, position: e.target.value as Settings['greeting']['position'] } })
          }
        >
          <option value="top-right">右上角</option>
          <option value="top-left">左上角</option>
        </select>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">启动时打招呼</div>
          <div className="row-desc">知了启动后，按当前时间问好</div>
        </div>
        <Toggle value={g.onStartup} onChange={(v) => void patch({ greeting: { ...g, onStartup: v } })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">新消息时轻提示</div>
          <div className="row-desc">有新提醒 / 简报时弹一次招呼卡；安静时段和正在看面板时不会打扰</div>
        </div>
        <Toggle value={g.onNewInfo} onChange={(v) => void patch({ greeting: { ...g, onNewInfo: v } })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">显示能力建议</div>
          <div className="row-desc">把 Skills / MCP / 脚本 / 关注任务等变成可点的具体任务</div>
        </div>
        <Toggle
          value={g.showSuggestions}
          onChange={(v) => void patch({ greeting: { ...g, showSuggestions: v } })}
        />
      </div>
      <div className="row row--flat">
        <div className="row-main">
          <div className="row-label">预览</div>
          <div className="row-desc">立即弹一次当前招呼卡</div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.greetingShow()}>
          弹一下
        </button>
      </div>
      <div className="row row--flat">
        <div className="row-main">
          <div className="row-label">角落说话气泡</div>
          <div className="row-desc">
            智能体主动说一两句时在桌角弹出；留到点击后打开完整对话。这里可以手动试一条
          </div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.speechShow()}>
          弹一下
        </button>
      </div>
    </section>
  )
}

export function VoiceSettings({ settings, patch, onNote }: BaseProps) {
  const [voices, setVoices] = useState<VoiceInfo[]>([])
  const platform = usePlatformInfo()
  const isWindows = (platform?.platform ?? fallbackPlatform()) === 'windows'
  const [realtime, setRealtime] = useState<RealtimeVoiceInfo | null>(null)
  const [rtKey, setRtKey] = useState('')
  const [rtWorkspace, setRtWorkspace] = useState('')
  const [rtVoice, setRtVoice] = useState('')

  useEffect(() => {
    let alive = true
    void window.zhiliao
      .voices()
      .then((vs) => {
        if (alive) setVoices(vs)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const zhVoices = voices.filter((v) => v.locale.startsWith('zh'))
  const otherVoices = voices.filter((v) => !v.locale.startsWith('zh'))
  const voiceOptions = [...zhVoices, ...otherVoices]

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
    <>
    <section className="sec">
      <h2>语音与朗读</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">语音识别</div>
          <div className="row-desc">DeepSeek ASR，约 ¥0.4/小时，中英文自动识别</div>
        </div>
        <Toggle value={settings.asrEnabled} onChange={(v) => void patch({ asrEnabled: v })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">朗读回答</div>
          <div className="row-desc">回答用系统语音或 DeepSeek 语音读出来</div>
        </div>
        <Toggle value={settings.ttsEnabled} onChange={(v) => void patch({ ttsEnabled: v })} />
      </div>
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
      <div className="row">
        <div className="row-main">
          <div className="row-label">音色</div>
          <div className="row-desc">
            {settings.ttsEngine === 'say' ? '系统里的中文音色' : 'Stella 女声 / Tide 男声'}
          </div>
        </div>
        <div className="row-actions">
          {settings.ttsEngine === 'say' ? (
            <select
              className="select"
              value={settings.voice}
              onChange={(e) => void patch({ voice: e.target.value })}
            >
              {settings.voice && !voiceOptions.some((v) => v.name === settings.voice) ? (
                <option value={settings.voice}>{settings.voice} · 未安装（用系统默认）</option>
              ) : null}
              {voiceOptions.map((v) => (
                <option key={`${v.name}-${v.locale}`} value={v.name}>
                  {v.name} · {v.locale}
                </option>
              ))}
            </select>
          ) : (
            <select
              className="select"
              value={settings.dsVoice}
              onChange={(e) => void patch({ dsVoice: e.target.value as Settings['dsVoice'] })}
            >
              <option value="stella">Stella · 女声</option>
              <option value="tide">Tide · 男声</option>
            </select>
          )}
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.speak('你好，我是知了。有什么想弄明白的，随时问我。')
            }
          >
            试听
          </button>
        </div>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">语速</div>
          <div className="row-desc">{settings.rate} 词/分钟</div>
        </div>
        <input
          className="range"
          type="range"
          min={120}
          max={260}
          step={5}
          value={settings.rate}
          onChange={(e) => void patch({ rate: Number(e.target.value) })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">语音提问后自动朗读</div>
          <div className="row-desc">
            用 {isWindows ? (platform?.shortcuts.voice ?? WINDOWS_SHORTCUTS.voice) : '⌥V'} 问的问题，回答会自动读出来
          </div>
        </div>
        <Toggle value={settings.autoRead} onChange={(v) => void patch({ autoRead: v })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">屏幕文字回答</div>
          <div className="row-desc">
            没有语音输出时，把回答以大字显示在屏幕中央；点击穿透、不抢焦点
          </div>
        </div>
        <Toggle
          value={settings.screenTextReplies}
          onChange={(v) => void patch({ screenTextReplies: v })}
        />
      </div>
      <div className="row row--flat">
        <div className="row-main">
          <div className="row-label">试一下</div>
          <div className="row-desc">立即在屏幕中央显示一条屏幕文字；挪开鼠标也不会挡住操作</div>
        </div>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() =>
            void window.zhiliao.screenTextShow(
              '你好，我是知了。\n以后我回答你时，都会在屏幕上写出我说了什么。'
            )
          }
        >
          显示一下
        </button>
      </div>
    </section>

    <section className="sec">
      <h2>实时语音（千问）</h2>
      <p className="row-desc">
        打电话时优先使用 Qwen-Audio-Realtime：回答边生成边读、可以随时打断。接入端点、业务空间和
        API Key 由 routerplus 的 <code className="code">qwen-realtime</code> connection 统一管理；
        知了只保留开关、模型和通话参数。没配置好或关闭时，自动回到上面的语音链路。
      </p>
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
                  : '关闭后仍可使用上面的普通语音链路'}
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
        </>
      )}
    </section>
    </>
  )
}

const MAC_SHORTCUT_ROWS: Array<[string, string]> = [
  ['⌥ Space', '划词 / 剪贴板提问'],
  ['⌥ ⇧ Space', '框选屏幕提问'],
  ['⌥ A', '截取整个屏幕（挂到输入框）'],
  ['⌥ V', '开始 / 结束语音'],
  ['⌥ Z', '展开 / 收起面板'],
  ['⌥ ⇧ M', '在指针所在桌面打开智能体菜单'],
  ['Esc', '收起面板 / 取消框选'],
  ['Enter', '发送'],
  ['Shift Enter', '换行']
]

export function ShortcutsSettings({ settings, patch }: BaseProps) {
  const platform = usePlatformInfo()
  const desktopUnit = platform?.desktopUnit ?? fallbackDesktopUnit()
  const DESKTOP = desktopUnit === 'space' ? '桌面' : '显示器'
  const isWindows = (platform?.platform ?? fallbackPlatform()) === 'windows'
  const defaultStop = platform?.shortcuts.stop ?? (isWindows ? WINDOWS_SHORTCUTS.stop : 'Alt+Shift+Escape')
  const stopOptions: Array<{ value: string; label: string }> = isWindows
    ? [
        { value: WINDOWS_SHORTCUTS.stop, label: 'Ctrl+Alt+Shift+Esc（默认）' },
        { value: 'CommandOrControl+Alt+Shift+F12', label: 'Ctrl+Alt+Shift+F12' },
        { value: 'CommandOrControl+Shift+Alt+Backspace', label: 'Ctrl+Shift+Alt+⌫' }
      ]
    : [
        { value: 'Alt+Shift+Escape', label: '⌥⇧Esc（默认）' },
        { value: 'CommandOrControl+Shift+Period', label: '⌘⇧.（冲突更少）' },
        { value: 'CommandOrControl+Shift+Backspace', label: '⌘⇧⌫' }
      ]
  const current = settings.stopShortcut || defaultStop
  const known = stopOptions.some((x) => x.value === current)
  const rows: Array<[string, string]> = isWindows
    ? [
        [platform?.shortcuts.ask ?? WINDOWS_SHORTCUTS.ask, '划词 / 剪贴板提问'],
        [platform?.shortcuts.vision ?? WINDOWS_SHORTCUTS.vision, '框选屏幕提问'],
        [platform?.shortcuts.screen ?? WINDOWS_SHORTCUTS.screen, '看屏幕（给建议 / 操作计划）'],
        [platform?.shortcuts.voice ?? WINDOWS_SHORTCUTS.voice, '开始 / 结束语音'],
        [platform?.shortcuts.panel ?? WINDOWS_SHORTCUTS.panel, '展开 / 收起面板'],
        [current, `停止当前${DESKTOP}任务与脚本`],
        [platform?.shortcuts.menu ?? WINDOWS_SHORTCUTS.menu, `在指针所在${DESKTOP}打开智能体菜单`],
        ['Esc', '收起面板 / 取消框选'],
        ['Enter', '发送'],
        ['Shift+Enter', '换行']
      ]
    : MAC_SHORTCUT_ROWS.map(([key, desc]) => [
        key,
        desc === '在指针所在桌面打开智能体菜单'
          ? `在指针所在${DESKTOP}打开智能体菜单`
          : desc
      ])
  return (
    <section className="sec">
      <h2>快捷键</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">停止 / 打断</div>
          <div className="row-desc">
            立即停止当前{DESKTOP}的任务、结束所有运行中的脚本（含循环脚本）并结束语音；失控时按它。
          </div>
        </div>
        <select
          className="select"
          value={current}
          onChange={(e) => void patch({ stopShortcut: e.target.value })}
        >
          {stopOptions.map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
          {known ? null : <option value={current}>{current}（当前自定义）</option>}
        </select>
      </div>
      <div className="keys">
        {rows.map(([k, d]) => (
          <div className="krow" key={k}>
            <kbd>{k}</kbd>
            <span>{d}</span>
          </div>
        ))}
      </div>
    </section>
  )
}
