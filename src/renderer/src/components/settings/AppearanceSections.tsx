import { useEffect, useState } from 'react'
import type { Settings, ThemeMode, VoiceInfo } from '../../../../shared/types'
import { settingsTarget } from '../../../../shared/settings-registry'
import { Toggle } from './controls'
import { WINDOWS_SHORTCUTS } from '../../../../shared/platform'
import { fallbackDesktopUnit, fallbackPlatform, usePlatformInfo } from '../../hooks/usePlatform'

interface BaseProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote?: (text: string) => void
}

const THEME_OPTIONS: Array<{ key: ThemeMode; label: string; hint: string }> = [
  { key: 'light', label: '浅色', hint: '明亮清爽的浅色界面' },
  { key: 'dark', label: '深色', hint: '沿用原有的深色外观' },
  { key: 'system', label: '跟随系统', hint: '随 macOS 外观自动切换' }
]

function ThemeIcon({ kind }: { kind: ThemeMode }) {
  if (kind === 'light') {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4.2" />
        <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" />
      </svg>
    )
  }
  if (kind === 'dark') {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 14.6A8.6 8.6 0 0 1 9.4 4 8.6 8.6 0 1 0 20 14.6Z" />
      </svg>
    )
  }
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="12.5" rx="2.2" />
      <path d="M9 20h6M12 17v3" />
    </svg>
  )
}

export function DesktopSettings({ settings, patch }: BaseProps) {
  const platform = usePlatformInfo()
  const isWindows = (platform?.platform ?? fallbackPlatform()) === 'windows'
  return (
    <>
    <section className="sec">
      <h2>外观主题</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">主题</div>
          <div className="row-desc">
            浅色 / 深色立即生效；「跟随系统」会随 macOS 的外观自动切换。
          </div>
        </div>
        <div className="theme-picker" role="radiogroup" aria-label="主题">
          {THEME_OPTIONS.map((o) => (
            <button
              key={o.key}
              type="button"
              role="radio"
              aria-checked={settings.theme === o.key}
              title={o.hint}
              className={`theme-option ${settings.theme === o.key ? 'theme-option--on' : ''}`}
              onClick={() => void patch({ theme: o.key })}
            >
              <ThemeIcon kind={o.key} />
              <span>{o.label}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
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
    </>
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
          <div className="row-desc">把麦克风采集的语音转成文字</div>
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
            没有语音输出时，把回答以大字显示在屏幕中央；卡片可关闭，其余区域点击穿透
          </div>
        </div>
        <Toggle
          value={settings.screenTextReplies}
          onChange={(v) => void patch({ screenTextReplies: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">屏幕文字停留时间</div>
          <div className="row-desc">卡片右上角随时可以点 × 关闭；除了 ×，卡片其余区域仍可点击穿透</div>
        </div>
        <select
          className="select"
          aria-label="屏幕文字停留时间"
          value={settings.screenTextDurationSec}
          onChange={(e) => void patch({ screenTextDurationSec: Number(e.target.value) })}
        >
          <option value={0}>自动（6–30 秒）</option>
          <option value={5}>5 秒</option>
          <option value={10}>10 秒</option>
          <option value={15}>15 秒</option>
          <option value={30}>30 秒</option>
          <option value={60}>60 秒</option>
          <option value={120}>120 秒</option>
          <option value={-1}>不自动收起</option>
        </select>
      </div>
      <div className="row row--flat">
        <div className="row-main">
          <div className="row-label">试一下</div>
          <div className="row-desc">立即在屏幕中央显示一条屏幕文字；卡片右上角可关闭</div>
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
      <div className="row row--flat">
        <button className="link" onClick={() => void window.zhiliao.openSettings(settingsTarget('models/voice'))}>
          设置语音模型与接入
        </button>
      </div>
    </section>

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
