import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Settings } from '../../../shared/types'
import {
  SETTINGS_GROUPS,
  SETTINGS_GROUP_MAP,
  SETTINGS_SECTION_MAP,
  normalizeSettingsTarget,
  parseSettingsPage,
  searchSettings,
  sectionsForGroup,
  settingsTarget,
  type SettingsSectionId,
  type SettingsTarget
} from '../../../shared/settings-registry'
import appIcon from '../assets/app-icon.png'
import { fallbackPlatform, usePlatformInfo } from '../hooks/usePlatform'
import {
  DesktopSettings,
  GreetingCardSettings,
  ShortcutsSettings,
  VoiceSettings
} from '../components/settings/AppearanceSections'
import { JevSettings, ModelKeysSettings } from '../components/settings/ModelSections'
import { AgentCollabSettings, AgentUsageSettings } from '../components/settings/AgentSections'
import {
  CapabilityInstallSection,
  CapabilityPackSection,
  ImSettings,
  PetNetSettings
} from '../components/settings/ConnectionSections'
import { ContextBundleSection } from '../components/settings/ContextBundleSection'
import { DocumentsSettings } from '../components/settings/DocumentSections'
import { AgentPluginExportSection } from '../components/settings/AgentPluginExportSection'
import { MeetingSection } from '../components/settings/MeetingSection'
import {
  MaterialsSettings,
  McpSettings,
  MemorySettings,
  SkillsSettings,
  WebSettings
} from '../components/settings/CapabilitySections'
import {
  AutomationsSettings,
  DigestSettings,
  GoalsSettings,
  MetricsSettings,
  PoliciesSettings,
  RemindersSettings,
  WatchesSettings
} from '../components/settings/ProactiveSections'
import { AgentRuntimeSettings, EvidenceSettingsSection } from '../components/settings/RuntimeSections'
import { SetupSettings } from '../components/settings/SetupSettings'
import { VoiceModelSettings } from '../components/settings/VoiceModelSettings'
import {
  DataSettings,
  PermissionsSettings,
  TasksSettings,
  UpdateSettings,
  UsageSettings
} from '../components/settings/SystemSections'

const PAGE_STORAGE_KEY = 'zhiliao.settings.page.v2'
const LEGACY_PAGE_STORAGE_KEY = 'zhiliao.settings.page'

function initialTarget(): SettingsTarget {
  try {
    const saved = localStorage.getItem(PAGE_STORAGE_KEY) ?? localStorage.getItem(LEGACY_PAGE_STORAGE_KEY)
    return parseSettingsPage(saved) ?? settingsTarget('models/setup')
  } catch {
    return settingsTarget('models/setup')
  }
}

export function SettingsApp() {
  const platformInfo = usePlatformInfo()
  const isWindows = (platformInfo?.platform ?? fallbackPlatform()) === 'windows'
  const [settings, setSettings] = useState<Settings | null>(null)
  const [appVersion, setAppVersion] = useState(__APP_VERSION__)
  const [target, setTarget] = useState<SettingsTarget>(initialTarget)
  const [note, setNote] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState<{ id: string; nonce: number } | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const scrollPositions = useRef<Record<string, number>>({})
  const lastSectionRef = useRef<SettingsSectionId>(target.section)
  const ready = settings !== null

  const refresh = useCallback(() => {
    void window.zhiliao.getSettings().then(setSettings)
  }, [])

  useEffect(() => {
    refresh()
    const onFocus = (): void => refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  useEffect(() => {
    void window.zhiliao.appVersion().then(setAppVersion).catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!note) return
    const t = window.setTimeout(() => setNote(null), 3200)
    return () => window.clearTimeout(t)
  }, [note])

  const flash = useCallback((text: string) => {
    setNote(text)
  }, [])

  const patch = useCallback(async (p: Partial<Settings>): Promise<void> => {
    try {
      const next = await window.zhiliao.setSettings(p)
      setSettings(next)
    } catch (err) {
      setNote(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [])

  const navigate = useCallback((next: SettingsTarget) => {
    setTarget(next)
    if (next.highlight) {
      setHighlight({ id: next.highlight, nonce: Date.now() + Math.random() })
    }
    else setHighlight(null)
    try {
      localStorage.setItem(PAGE_STORAGE_KEY, next.section)
    } catch {
      /* ignore */
    }
  }, [])

  const selectSection = useCallback(
    (section: SettingsSectionId) => navigate(settingsTarget(section)),
    [navigate]
  )

  // 主进程深链：打开设置时带 target，切到对应分类 / 子页并高亮
  useEffect(() => {
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'settings:open' && evt.target) {
        const next = normalizeSettingsTarget(evt.target)
        if (next) navigate(next)
        // 事件已收到，清掉主进程里为加载中窗口暂存的同一目标
        void window.zhiliao.settingsTakeOpenTarget?.().catch(() => undefined)
      }
    })
    void window.zhiliao
      .settingsTakeOpenTarget?.()
      .then((pending) => {
        const next = normalizeSettingsTarget(pending)
        if (next) navigate(next)
      })
      .catch(() => undefined)
    return () => {
      off()
    }
  }, [navigate])

  // 切换子页：恢复该子页上次滚动位置（首次从顶部开始）
  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    const previous = lastSectionRef.current
    if (previous !== target.section) {
      scrollPositions.current[previous] = el.scrollTop
      lastSectionRef.current = target.section
      el.scrollTop = scrollPositions.current[target.section] ?? 0
    }
  }, [target.section, ready])

  // 深链高亮：滚动到目标控件并高亮 1.5 秒
  useEffect(() => {
    if (!highlight?.id) return
    if (!ready) return
    const root = contentRef.current
    if (!root) return
    const el = root.querySelector<HTMLElement>(
      `[data-highlight="${CSS.escape(highlight.id)}"]`
    )
    if (!el) return
    // 深链指向折叠区里的控件时，先把外层 <details> 展开再滚动
    let details = el.closest('details') as HTMLDetailsElement | null
    while (details) {
      details.open = true
      details = details.parentElement?.closest('details') ?? null
    }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.add('set-highlight')
    const timer = window.setTimeout(() => el.classList.remove('set-highlight'), 1600)
    const clearTimer = window.setTimeout(() => {
      setHighlight((cur) => (cur && cur.nonce === highlight.nonce ? null : cur))
    }, 1700)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(clearTimer)
      el.classList.remove('set-highlight')
    }
  }, [highlight, target.section, ready])

  useEffect(() => {
    try {
      localStorage.setItem(PAGE_STORAGE_KEY, target.section)
      localStorage.removeItem(LEGACY_PAGE_STORAGE_KEY)
    } catch {
      /* ignore */
    }
  }, [target.section])

  const results = useMemo(() => searchSettings(query), [query])
  const activeGroup = SETTINGS_GROUP_MAP[target.group]
  const activeSection = SETTINGS_SECTION_MAP[target.section]

  const renderSection = () => {
    const common = { settings: settings!, patch, onNote: flash }
    switch (target.section) {
      case 'appearance/desktop':
        return <DesktopSettings settings={settings!} patch={patch} />
      case 'appearance/greeting':
        return <GreetingCardSettings settings={settings!} patch={patch} />
      case 'appearance/voice':
        return <VoiceSettings settings={settings!} patch={patch} />
      case 'appearance/shortcuts':
        return <ShortcutsSettings settings={settings!} patch={patch} />
      case 'models/keys':
        return <ModelKeysSettings onNote={flash} settings={settings!} patch={patch} />
      case 'models/setup':
        return <SetupSettings settings={settings!} patch={patch} onNote={flash} onNavigate={selectSection} />
      case 'models/jev':
        return <JevSettings {...common} onNavigate={selectSection} />
      case 'models/voice':
        return <VoiceModelSettings {...common} />
      case 'agents/usage':
        return (
          <AgentUsageSettings settings={settings!} onPatch={patch} onNote={flash} />
        )
      case 'agents/collab':
        return (
          <AgentCollabSettings settings={settings!} onPatch={patch} onNote={flash} />
        )
      case 'agents/runtime':
        return <AgentRuntimeSettings {...common} />
      case 'agents/petnet':
        return <PetNetSettings {...common} />
      case 'capabilities/web':
        return <WebSettings {...common} />
      case 'capabilities/skills':
        return <SkillsSettings {...common} />
      case 'capabilities/mcp':
        return <McpSettings {...common} />
      case 'capabilities/im':
        return <ImSettings {...common} />
      case 'capabilities/pack':
        return (
          <>
            <CapabilityPackSection {...common} />
            <CapabilityInstallSection {...common} />
            <AgentPluginExportSection onNote={flash} />
            <ContextBundleSection onNote={flash} />
            <MeetingSection onNote={flash} />
          </>
        )
      case 'capabilities/documents':
        return <DocumentsSettings onNote={flash} />
      case 'proactive/digest':
        return <DigestSettings {...common} />
      case 'proactive/reminders':
        return <RemindersSettings {...common} />
      case 'proactive/watches':
        return <WatchesSettings {...common} />
      case 'proactive/goals':
        return <GoalsSettings {...common} onNavigate={selectSection} />
      case 'proactive/automations':
        return <AutomationsSettings {...common} />
      case 'proactive/policies':
        return <PoliciesSettings {...common} />
      case 'proactive/metrics':
        return <MetricsSettings {...common} onNavigate={selectSection} />
      case 'knowledge/memory':
        return <MemorySettings {...common} />
      case 'knowledge/materials':
        return <MaterialsSettings {...common} />
      case 'system/permissions':
        return <PermissionsSettings {...common} />
      case 'system/tasks':
        return <TasksSettings {...common} />
      case 'system/evidence':
        return <EvidenceSettingsSection {...common} />
      case 'system/usage':
        return <UsageSettings />
      case 'system/data':
        return <DataSettings {...common} />
      case 'system/update':
        return <UpdateSettings {...common} />
      default:
        return null
    }
  }

  if (!settings) {
    return <div className="settings settings--loading">载入中…</div>
  }

  return (
    <div className="settings" data-settings-section={target.section}>
      {!isWindows && <div className="settings-drag" />}
      <div className="settings-shell">
        <aside className="settings-sidebar" aria-label="设置分类">
          <div className="settings-brand">
            <div className="settings-brand-logo">
              <img src={appIcon} alt={platformInfo?.productName ?? '知了'} />
            </div>
            <div>
              <h1>{platformInfo?.productName ?? '知了'}</h1>
              <p>设置</p>
            </div>
          </div>
          <div className="settings-search">
            <input
              className="input"
              placeholder="搜索设置"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="搜索设置"
            />
            {query.trim() ? (
              <div className="settings-search-results" role="listbox">
                {results.length === 0 ? (
                  <div className="settings-search-empty">没有匹配的设置</div>
                ) : (
                  results.map((r) => (
                    <button
                      key={r.section.id}
                      className="settings-search-item"
                      onClick={() => {
                        selectSection(r.section.id)
                        setQuery('')
                      }}
                    >
                      <span className="settings-search-label">{r.section.label}</span>
                      <span className="settings-search-group">
                        {r.group.label} · {r.matched}
                      </span>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>
          {target.section !== 'models/setup' && (
            <button className="settings-setup-link link" onClick={() => selectSection('models/setup')}>
              快速设置
            </button>
          )}
          <nav className="settings-nav">
            {SETTINGS_GROUPS.map((group) => {
              const active = group.id === target.group
              const sections = sectionsForGroup(group.id)
              return (
                <div className="settings-nav-group" key={group.id}>
                  <button
                    className={`settings-nav-group-btn ${active ? 'settings-nav-group-btn--on' : ''}`}
                    onClick={() => {
                      if (active) return
                      const first = sections[0]
                      if (first) selectSection(first.id)
                    }}
                    aria-expanded={active}
                  >
                    <span className="settings-nav-group-label">{group.label}</span>
                  </button>
                  {active ? (
                    <div className="settings-subnav">
                      {sections.map((section) => (
                        <button
                          key={section.id}
                          className={`settings-subnav-btn ${section.id === target.section ? 'settings-subnav-btn--on' : ''}`}
                          onClick={() => selectSection(section.id)}
                          aria-current={section.id === target.section ? 'page' : undefined}
                        >
                          {section.label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </nav>
          <div className="settings-sidebar-foot">
            <span>{platformInfo?.productName ?? '知了'} v{appVersion}</span>
            <button className="link" onClick={() => selectSection('system/update')}>
              检查更新
            </button>
          </div>
        </aside>

        <main className="settings-main">
          <header className="settings-header">
            <div className="settings-section-head">
              <h2>{activeSection.label}</h2>
              <p>{activeSection.description}</p>
            </div>
            <nav className="settings-tabs" aria-label="子页">
              {sectionsForGroup(activeGroup.id).map((section) => (
                <button
                  key={section.id}
                  className={`set-tab ${section.id === target.section ? 'set-tab--on' : ''}`}
                  onClick={() => selectSection(section.id)}
                  aria-current={section.id === target.section ? 'page' : undefined}
                >
                  {section.label}
                </button>
              ))}
            </nav>
          </header>
          <div
            className="settings-content"
            ref={contentRef}
            onScroll={(e) => {
              scrollPositions.current[target.section] = e.currentTarget.scrollTop
            }}
          >
            <div className="settings-section" key={target.section}>
              {renderSection()}
            </div>
          </div>
        </main>
      </div>
      {note && <div className="toast toast--settings">{note}</div>}
    </div>
  )
}
