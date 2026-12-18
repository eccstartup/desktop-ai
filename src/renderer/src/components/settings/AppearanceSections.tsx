import { useEffect, useState } from 'react'
import type { AnswerMode, Settings, VoiceInfo } from '../../../../shared/types'
import { Toggle } from './controls'
import { WINDOWS_SHORTCUTS } from '../../../../shared/platform'
import { fallbackDesktopUnit, fallbackPlatform, usePlatformInfo } from '../../hooks/usePlatform'

interface BaseProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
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

export function VoiceSettings({ settings, patch }: BaseProps) {
  const [voices, setVoices] = useState<VoiceInfo[]>([])
  const platform = usePlatformInfo()
  const isWindows = (platform?.platform ?? fallbackPlatform()) === 'windows'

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

  return (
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
    </section>
  )
}

const MAC_SHORTCUT_ROWS: Array<[string, string]> = [
  ['⌥ Space', '划词 / 剪贴板提问'],
  ['⌥ ⇧ Space', '框选屏幕提问'],
  ['⌥ A', '看屏幕（给建议 / 操作计划）'],
  ['⌥ V', '开始 / 结束语音'],
  ['⌥ Z', '展开 / 收起面板'],
  ['⌥ ⇧ Esc', '停止当前桌面工作'],
  ['⌥ ⇧ M', '在指针所在桌面打开智能体菜单'],
  ['Esc', '收起面板 / 取消框选'],
  ['Enter', '发送'],
  ['Shift Enter', '换行']
]

export function ShortcutsSettings() {
  const platform = usePlatformInfo()
  const desktopUnit = platform?.desktopUnit ?? fallbackDesktopUnit()
  const DESKTOP = desktopUnit === 'space' ? '桌面' : '显示器'
  const isWindows = (platform?.platform ?? fallbackPlatform()) === 'windows'
  const rows: Array<[string, string]> = isWindows
    ? [
        [platform?.shortcuts.ask ?? WINDOWS_SHORTCUTS.ask, '划词 / 剪贴板提问'],
        [platform?.shortcuts.vision ?? WINDOWS_SHORTCUTS.vision, '框选屏幕提问'],
        [platform?.shortcuts.screen ?? WINDOWS_SHORTCUTS.screen, '看屏幕（给建议 / 操作计划）'],
        [platform?.shortcuts.voice ?? WINDOWS_SHORTCUTS.voice, '开始 / 结束语音'],
        [platform?.shortcuts.panel ?? WINDOWS_SHORTCUTS.panel, '展开 / 收起面板'],
        [platform?.shortcuts.stop ?? WINDOWS_SHORTCUTS.stop, `停止当前${DESKTOP}工作`],
        [platform?.shortcuts.menu ?? WINDOWS_SHORTCUTS.menu, `在指针所在${DESKTOP}打开智能体菜单`],
        ['Esc', '收起面板 / 取消框选'],
        ['Enter', '发送'],
        ['Shift+Enter', '换行']
      ]
    : MAC_SHORTCUT_ROWS.map(([key, desc]) => [
        key,
        desc === '停止当前桌面工作'
          ? `停止当前${DESKTOP}工作`
          : desc === '在指针所在桌面打开智能体菜单'
            ? `在指针所在${DESKTOP}打开智能体菜单`
            : desc
      ])
  return (
    <section className="sec">
      <h2>快捷键</h2>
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
