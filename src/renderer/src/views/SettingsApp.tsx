import { useCallback, useEffect, useRef, useState } from 'react'
import type { AnswerMode, Permissions, Settings, Stats, VoiceInfo } from '../../../shared/types'
import { Mascot } from '../components/Mascot'
import { CapabilitySettings } from '../components/CapabilitySettings'
import { ConfigSettings } from '../components/ConfigSettings'
import { AgentSettings } from '../components/AgentSettings'

const MODES: Array<{ key: AnswerMode; label: string; desc: string }> = [
  { key: 'quick', label: '秒懂', desc: '120 字以内，带一个类比' },
  { key: 'explain', label: '展开', desc: '结论 → 是什么 → 比方 → 例子' },
  { key: 'expand', label: '往外挖', desc: '前置概念、相邻概念、延伸方向' }
]

export type SettingsPage =
  | 'general'
  | 'appearance'
  | 'agents'
  | 'agent'
  | 'knowledge'
  | 'integration'
  | 'automation'
  | 'system'
  | 'config'

const SETTINGS_PAGES: Array<{ key: SettingsPage; label: string }> = [
  { key: 'general', label: '基础' },
  { key: 'appearance', label: '外观与语音' },
  { key: 'agents', label: '智能体' },
  { key: 'agent', label: '运行与能力' },
  { key: 'knowledge', label: '记忆与技能' },
  { key: 'integration', label: '集成' },
  { key: 'automation', label: '自动化' },
  { key: 'config', label: '模型与配置' },
  { key: 'system', label: '权限与数据' }
]

const PAGE_STORAGE_KEY = 'zhiliao.settings.page'

function Toggle({
  value,
  onChange,
  disabled
}: {
  value: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      className={`toggle ${value ? 'toggle--on' : ''}`}
      role="switch"
      aria-checked={value}
      disabled={disabled}
      onClick={() => onChange(!value)}
    >
      <span />
    </button>
  )
}

function money(usd: number): string {
  return `¥${(usd * 7.2).toFixed(usd * 7.2 < 1 ? 3 : 2)}`
}

export function SettingsApp() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [appVersion, setAppVersion] = useState('')
  const [page, setPage] = useState<SettingsPage>(() => {
    try {
      const saved = localStorage.getItem(PAGE_STORAGE_KEY)
      if (saved && SETTINGS_PAGES.some((p) => p.key === saved)) return saved as SettingsPage
    } catch {
      /* ignore */
    }
    return 'general'
  })
  useEffect(() => {
    try {
      localStorage.setItem(PAGE_STORAGE_KEY, page)
    } catch {
      /* ignore */
    }
  }, [page])
  const rootRef = useRef<HTMLDivElement>(null)
  const [keyInput, setKeyInput] = useState('')
  const [hasKey, setHasKey] = useState(false)
  const [voices, setVoices] = useState<VoiceInfo[]>([])
  const [perms, setPerms] = useState<Permissions | null>(null)
  const [stats, setStats] = useState<Stats | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [diag, setDiag] = useState<{ trusted: boolean; via: string; length: number } | null>(null)
  const [screenDiag, setScreenDiag] = useState<{ status: string; ok: boolean; size: string; method: string } | null>(null)
  const [autoDiag, setAutoDiag] = useState<{ ok: boolean; error?: string } | null>(null)
  const [jevKey, setJevKeyInput] = useState('')
  const [hasJev, setHasJev] = useState(false)
  const [jevTesting, setJevTesting] = useState(false)

  const refresh = useCallback(() => {
    void Promise.all([
      window.zhiliao.getSettings(),
      window.zhiliao.hasApiKey().catch(() => false),
      window.zhiliao.hasJevKey().catch(() => false),
      window.zhiliao.permissions().catch(() => null),
      window.zhiliao.stats().catch(() => null)
    ]).then(([s, hk, hj, pm, st]) => {
      setSettings(s)
      setHasKey(hk)
      setHasJev(hj)
      setPerms(pm)
      setStats(st)
    })
  }, [])

  // 音色列表要跑 `say -v ?`，比较慢，单独加载，不挡住整个页面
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

  useEffect(() => {
    refresh()
    const onFocus = (): void => refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  useEffect(() => {
    void window.zhiliao.appVersion().then(setAppVersion)
  }, [])

  useEffect(() => {
    if (!note) return
    const t = window.setTimeout(() => setNote(null), 3200)
    return () => window.clearTimeout(t)
  }, [note])

  const patch = useCallback(async (p: Partial<Settings>) => {
    const next = await window.zhiliao.setSettings(p)
    setSettings(next)
  }, [])

  const saveKey = useCallback(async () => {
    const key = keyInput.trim()
    if (!key) {
      setNote('先粘贴一个 Key')
      return
    }
    const res = await window.zhiliao.setApiKey(key)
    setHasKey(res.hasKey)
    setKeyInput('')
    setNote('已保存到系统钥匙串')
  }, [keyInput])

  const testKey = useCallback(async () => {
    setTesting(true)
    try {
      const res = await window.zhiliao.testKey()
      setNote(res.ok ? '连通了，可以开始问' : `没通：${res.error ?? '未知错误'}`)
    } finally {
      setTesting(false)
    }
  }, [])

  const runDiag = useCallback(async () => {
    const r = await window.zhiliao.diagnoseSelection()
    setDiag(r)
    const map: Record<string, string> = {
      ax: '辅助功能直读',
      cgevent: '⌘C（CGEvent）',
      applescript: '⌘C（System Events）',
      clipboard: '剪贴板里的旧内容',
      none: '什么都没读到'
    }
    setNote(`${r.trusted ? '辅助功能已授权' : '辅助功能未授权'} · ${map[r.via] ?? r.via} · ${r.length} 字`)
  }, [])

  const runScreenDiag = useCallback(async () => {
    const r = await window.zhiliao.diagnoseScreen()
    setScreenDiag(r)
    setNote(
      r.ok
        ? `屏幕录制已可用：${r.method} 抓到 ${r.size} 的画面`
        : `没抓到画面（${r.method}）· 系统状态 ${r.status}。去 隐私与安全性 → 屏幕录制，删掉「知了」再重新添加一次`
    )
  }, [])

  const runAutomationTest = useCallback(async () => {
    const r = await window.zhiliao.agentAutomation()
    setAutoDiag(r)
    setNote(r.ok ? '自动化已可用，可以执行操作计划了' : `自动化还不可用：${r.error ?? '未知原因'}`)
  }, [])

  const saveJevKey = useCallback(async () => {
    const key = jevKey.trim()
    if (!key) {
      setNote('先粘贴 Jev 的 Key')
      return
    }
    const res = await window.zhiliao.setJevKey(key)
    setHasJev(res.hasKey)
    setJevKeyInput('')
    setNote('Jev Key 已保存')
  }, [jevKey])

  const testJev = useCallback(async () => {
    setJevTesting(true)
    try {
      const r = await window.zhiliao.jevTest()
      setNote(r.ok ? `Jev 通了（这次用了 ${r.tokens ?? 0} 个输入 token）` : `Jev 没通：${r.error ?? '未知'}`)
    } finally {
      setJevTesting(false)
    }
  }, [])

  const preview = useCallback(() => {
    void window.zhiliao.speak('你好，我是知了。有什么想弄明白的，随时问我。')
  }, [])

  if (!settings) {
    return <div className="settings settings--loading">载入中…</div>
  }

  const zhVoices = voices.filter((v) => v.locale.startsWith('zh'))
  const otherVoices = voices.filter((v) => !v.locale.startsWith('zh'))
  const voiceOptions = [...zhVoices, ...otherVoices]

  const permRow = (
    label: string,
    ok: boolean,
    detail: string,
    action: () => void,
    actionLabel = '去设置'
  ) => (
    <div className="row">
      <div className="row-main">
        <div className="row-label">
          {label}
          <span className={`pill ${ok ? 'pill--ok' : 'pill--warn'}`}>{ok ? '已授权' : '未授权'}</span>
        </div>
        <div className="row-desc">{detail}</div>
      </div>
      <button className="btn btn--ghost btn--sm" onClick={action}>
        {actionLabel}
      </button>
    </div>
  )

  return (
    <div className="settings" data-settings-page={page} ref={rootRef}>
      <header className="set-head">
        <div className="set-brand">
          <div className="set-orb">
            <Mascot size={38} />
          </div>
          <div>
            <h1>知了</h1>
            <p>常驻屏幕顶端的 AI 助手</p>
          </div>
        </div>
      </header>

      <nav className="set-tabs" aria-label="设置分类">
        {SETTINGS_PAGES.map((item) => (
          <button
            key={item.key}
            className={`set-tab ${page === item.key ? 'set-tab--on' : ''}`}
            onClick={() => setPage(item.key)}
            aria-current={page === item.key ? 'page' : undefined}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="set-body">
        <section className="sec" data-page="general">
          <h2>模型与密钥</h2>
          <div className="row">
            <div className="row-main">
              <div className="row-label">
                DeepSeek API Key
                <span className={`pill ${hasKey ? 'pill--ok' : 'pill--warn'}`}>
                  {hasKey ? '已保存' : '未设置'}
                </span>
              </div>
              <div className="row-desc">
                加密后存在本机「应用支持」目录，文件权限 600，只有当前用户能读。在 platform.deepseek.com 生成。
              </div>
            </div>
          </div>
          <div className="key-row">
            <input
              className="input"
              type="password"
              placeholder={hasKey ? '已保存，粘贴新的可以覆盖' : 'sk-…'}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveKey()
              }}
            />
            <button className="btn btn--primary" onClick={() => void saveKey()}>
              保存
            </button>
            <button className="btn btn--ghost" disabled={testing} onClick={() => void testKey()}>
              {testing ? '测试中…' : '测试连通'}
            </button>
          </div>
          <div className="row row--flat">
            <div className="row-main">
              <div className="row-label">默认模型</div>
              <div className="row-desc">
                deepseek-flash · 1M 上下文 · 能看图 · 默认关闭深度思考（更快）。可在「模型与配置」里按角色替换
              </div>
            </div>
            <code className="code">deepseek-flash</code>
          </div>
        </section>

        <section className="sec" data-page="general">
          <h2>默认回答口径</h2>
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

        <section className="sec" data-page="appearance">
          <h2>语音</h2>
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
                  ? 'macOS 自带语音：免费、离线'
                  : 'DeepSeek 语音：更像真人，约 ¥0.3/千字'}
              </div>
            </div>
            <select
              className="select"
              value={settings.ttsEngine}
              onChange={(e) => void patch({ ttsEngine: e.target.value as Settings['ttsEngine'] })}
            >
              <option value="say">macOS 系统语音（免费）</option>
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
              <button className="btn btn--ghost btn--sm" onClick={preview}>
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
              <div className="row-desc">用 ⌥V 问的问题，回答会自动读出来</div>
            </div>
            <Toggle value={settings.autoRead} onChange={(v) => void patch({ autoRead: v })} />
          </div>
        </section>

        <section className="sec" data-page="appearance">
          <h2>外观与行为</h2>
          <div className="row">
            <div className="row-main">
              <div className="row-label">自动执行：每步间隔</div>
              <div className="row-desc">点一下、输完字之后等多久再做下一步。太快会重复做同一件事</div>
            </div>
            <select
              className="select"
              value={settings.stepDelay}
              onChange={(e) => void patch({ stepDelay: Number(e.target.value) })}
            >
              <option value={500}>0.5 秒（快，容易重复）</option>
              <option value={900}>0.9 秒（默认）</option>
              <option value={1500}>1.5 秒（稳）</option>
              <option value={2500}>2.5 秒（很稳）</option>
            </select>
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">自动执行：每轮间隔</div>
              <div className="row-desc">一轮动作做完、重新截图之前的等待</div>
            </div>
            <select
              className="select"
              value={settings.roundDelay}
              onChange={(e) => void patch({ roundDelay: Number(e.target.value) })}
            >
              <option value={1000}>1 秒</option>
              <option value={1500}>1.5 秒（默认）</option>
              <option value={2500}>2.5 秒</option>
              <option value={4000}>4 秒（加载慢的网页）</option>
            </select>
          </div>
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
              <div className="row-label">菜单栏图标</div>
              <div className="row-desc">显示后可以从菜单栏快速提问</div>
            </div>
            <Toggle value={settings.showTray} onChange={(v) => void patch({ showTray: v })} />
          </div>
        </section>

        <section className="sec" data-page="system">
          <h2>权限</h2>
          {perms &&
            permRow(
              '辅助功能',
              perms.accessibility,
              '有了它才能「选中文字直接按快捷键提问」。授权后需要重启知了一次。',
              () => {
                void window.zhiliao.requestAccessibility()
                void window.zhiliao.openPermission('accessibility')
              },
              '请求授权'
            )}
          {perms &&
            permRow(
              '屏幕录制',
              screenDiag ? screenDiag.ok : perms.screen === 'granted',
              '框选屏幕提问需要它。系统那个状态字符串经常是旧的，用下面的「抓一张试试」更准。',
              () => void runScreenDiag()
            )}
          <div className="row">
            <div className="row-main">
              <div className="row-label">
                屏幕录制自检
                {screenDiag && (
                  <span className={`pill ${screenDiag.ok ? 'pill--ok' : 'pill--warn'}`}>
                    {screenDiag.ok ? `能抓到 ${screenDiag.size}` : `抓不到 · ${screenDiag.method}`}
                  </span>
                )}
              </div>
              <div className="row-desc">它真的去抓一张小图，抓得到才算能用</div>
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => void runScreenDiag()}>
              抓一张试试
            </button>
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">
                选词自检
                {diag && (
                  <span className={`pill ${diag.length > 0 ? 'pill--ok' : 'pill--warn'}`}>
                    {diag.length > 0 ? `${diag.length} 字` : '没读到'}
                  </span>
                )}
              </div>
              <div className="row-desc">先在任何应用里选中一段字，再点这里，看走的是哪条通道</div>
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => void runDiag()}>
              测一下
            </button>
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">
                自动化（控制其他应用）
                {autoDiag && (
                  <span className={`pill ${autoDiag.ok ? 'pill--ok' : 'pill--warn'}`}>
                    {autoDiag.ok ? '已可用' : '未授权'}
                  </span>
                )}
              </div>
              <div className="row-desc">执行「操作计划」时要用；第一次执行会弹「知了 想要控制 System Events」</div>
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => void runAutomationTest()}>
              测一下
            </button>
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">改完权限要重启一次</div>
              <div className="row-desc">辅助功能和屏幕录制的授权，macOS 只对重启后的应用生效</div>
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.relaunch()}>
              重启知了
            </button>
          </div>
          {perms &&
            permRow(
              '麦克风',
              perms.microphone === 'granted',
              '语音提问需要它。',
              () => {
                void window.zhiliao.requestMic()
                void window.zhiliao.openPermission('microphone')
              },
              '请求授权'
            )}
        </section>

        <section className="sec" data-page="system">
          <h2>自动执行的判断（Jev）</h2>
          <div className="row">
            <div className="row-main">
              <div className="row-label">
                用 Jev 判断「做完了吗」（TypeSafe 官方）
                <span className={`pill ${settings.jevEnabled ? 'pill--ok' : 'pill--warn'}`}>
                  {settings.jevEnabled ? '已开' : '关'}
                </span>
              </div>
              <div className="row-desc">
                Jev 是 TypeSafe 的 System One 决策模型：只对文本下判断、不生成文字。知了每轮把「界面元素 + 已做动作」喂给它，判断目标完成没有、页面是否还在加载。官方文档明确不支持图片输入。
              </div>
            </div>
            <Toggle value={settings.jevEnabled} onChange={(v) => void patch({ jevEnabled: v })} />
          </div>
          <div className="key-row">
            <input
              className="input"
              type="password"
              placeholder={hasJev ? '已保存，粘贴新的可覆盖' : 'sk-…（typesafe.ai 控制台创建）'}
              value={jevKey}
              onChange={(e) => setJevKeyInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveJevKey()
              }}
            />
            <button className="btn btn--primary" onClick={() => void saveJevKey()}>
              保存
            </button>
            <button className="btn btn--ghost" disabled={jevTesting} onClick={() => void testJev()}>
              {jevTesting ? '测试中…' : '测试'}
            </button>
          </div>
          <div className="key-row">
            <input
              className="input"
              value={settings.jevBaseUrl}
              onChange={(e) => void patch({ jevBaseUrl: e.target.value })}
              placeholder="https://api.typesafe.ai"
            />
            <span className="row-desc" style={{ whiteSpace: 'nowrap' }}>
              官方端点
            </span>
          </div>
        </section>

        <section className="sec" data-page="system">
          <h2>花费</h2>
          <div className="stat-grid">
            <div className="stat">
              <span>今天</span>
              <strong>{stats ? money(stats.today.costUsd) : '—'}</strong>
              <em>{stats?.today.count ?? 0} 次</em>
            </div>
            <div className="stat">
              <span>本月</span>
              <strong>{stats ? money(stats.month.costUsd) : '—'}</strong>
              <em>{stats?.month.count ?? 0} 次</em>
            </div>
            <div className="stat">
              <span>累计</span>
              <strong>{stats ? money(stats.total.costUsd) : '—'}</strong>
              <em>{stats?.total.count ?? 0} 次</em>
            </div>
          </div>
          <div className="row row--flat">
            <div className="row-main">
              <div className="row-desc">
                按模型配置里的价格估算；默认 deepseek-flash 高峰时段（UTC 01–04、06–10 工作日）价格翻倍。
              </div>
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.openExternal('https://platform.deepseek.com/')}>
              去控制台
            </button>
          </div>
        </section>

        <section className="sec" data-page="general">
          <h2>快捷键</h2>
          <div className="keys">
            {[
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
            ].map(([k, d]) => (
              <div className="krow" key={k}>
                <kbd>{k}</kbd>
                <span>{d}</span>
              </div>
            ))}
          </div>
        </section>

        <AgentSettings onNote={setNote} settings={settings} onPatch={patch} />

        <CapabilitySettings settings={settings} patch={patch} />

        <ConfigSettings onNote={setNote} />

        <section className="sec sec--danger" data-page="system">
          <h2>数据</h2>
          <div className="row">
            <div className="row-main">
              <div className="row-label">清空追问历史</div>
              <div className="row-desc">只删除本机记录，不影响 DeepSeek 账户</div>
            </div>
            <button
              className="btn btn--ghost btn--sm"
              onClick={async () => {
                if (!window.confirm('确定清空追问历史？此操作无法恢复。')) return
                await window.zhiliao.clearHistory()
                setNote('历史已清空')
                refresh()
              }}
            >
              清空
            </button>
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">退出知了</div>
              <div className="row-desc">退出后快捷键和常驻小球都会消失</div>
            </div>
            <button className="btn btn--danger btn--sm" onClick={() => void window.zhiliao.quit()}>
              退出
            </button>
          </div>
        </section>

        <footer className="set-foot">
          <span>知了 v{appVersion || '0.11.2'}</span>
          <span>智能体、环境与模型可在「智能体 / 模型与配置」里调整</span>
        </footer>
      </div>

      {note && <div className="toast toast--settings">{note}</div>}
    </div>
  )
}
