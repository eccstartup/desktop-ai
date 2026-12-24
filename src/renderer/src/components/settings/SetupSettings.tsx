import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { ConfigInfo } from '../../../../shared/config'
import { REALTIME_PROVIDER_ID, type RealtimeVoiceInfo } from '../../../../shared/realtime'
import { getProviderPreset } from '../../../../shared/providerPresets'
import type { SettingsSectionId } from '../../../../shared/settings-registry'
import type { Settings } from '../../../../shared/types'
import { PermissionsSettings } from './SystemSections'
import { fallbackPlatform, usePlatformInfo } from '../../hooks/usePlatform'

type Result = { ok: boolean; error?: string }

function KeyField({ label, saved, getKeyUrl, onSave, onTest }: {
  label: string
  saved: boolean
  getKeyUrl?: string
  onSave: (key: string) => Promise<Result>
  onTest?: () => Promise<Result>
}) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<'saving' | 'testing' | null>(null)
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null)

  const run = async (kind: 'saving' | 'testing'): Promise<void> => {
    if (busy || (kind === 'saving' && !key.trim())) return
    setBusy(kind)
    setMessage(null)
    try {
      const result = kind === 'saving' ? await onSave(key.trim()) : await onTest?.()
      if (!result) return
      if (result.ok && kind === 'saving') setKey('')
      setMessage({
        ok: result.ok,
        text: result.ok ? (kind === 'saving' ? '已保存' : '连接测试通过') : result.error ?? '操作失败，请重试'
      })
    } catch {
      setMessage({ ok: false, text: '操作失败，请重试' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <form className="key-row setup-key" onSubmit={(event) => {
        event.preventDefault()
        void run('saving')
      }}>
        <input
          className="input"
          type="password"
          aria-label={label}
          autoComplete="off"
          placeholder={saved ? '粘贴新的 Key 可更换' : '粘贴 ' + label}
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
        <button type="submit" className="btn btn--primary btn--sm" disabled={!!busy || !key.trim()}>
          {busy === 'saving' ? '保存中…' : '保存'}
        </button>
        {onTest && (
          <button type="button" className="btn btn--ghost btn--sm" disabled={!!busy || !saved} onClick={() => void run('testing')}>
            {busy === 'testing' ? '测试中…' : '测试连通'}
          </button>
        )}
      </form>
      {getKeyUrl && (
        <button className="link" onClick={() => void window.zhiliao.openExternal(getKeyUrl)}>
          去获取 Key
        </button>
      )}
      {message && <p className={message.ok ? 'row-desc' : 'config-error'} role="status">{message.text}</p>}
    </>
  )
}

function SetupStep({ title, note, status, ok, children }: {
  title: string
  note: string
  status: string
  ok?: boolean
  children: ReactNode
}) {
  return (
    <details className="setup-step">
      <summary>
        <span><strong>{title}</strong><small>{note}</small></span>
        <span className={ok ? 'pill pill--ok' : 'pill'}>{status}</span>
      </summary>
      <div className="setup-step-body">{children}</div>
    </details>
  )
}

export function SetupSettings({ settings, patch, onNote, onNavigate }: {
  settings: Settings
  patch: (patch: Partial<Settings>) => Promise<void>
  onNote: (text: string) => void
  onNavigate: (section: SettingsSectionId) => void
}) {
  const platform = usePlatformInfo()
  const isWindows = (platform?.platform ?? fallbackPlatform()) === 'windows'
  const [info, setInfo] = useState<ConfigInfo>()
  const [hasMain, setHasMain] = useState(false)
  const [hasJev, setHasJev] = useState(false)
  const [realtime, setRealtime] = useState<RealtimeVoiceInfo>()

  const refresh = useCallback(async () => {
    await Promise.allSettled([
      window.zhiliao.configInfo().then(setInfo),
      window.zhiliao.hasApiKey().then(setHasMain),
      window.zhiliao.hasJevKey().then(setHasJev),
      window.zhiliao.realtimeInfo().then(setRealtime)
    ])
  }, [])

  useEffect(() => {
    const onFocus = (): void => { void refresh() }
    onFocus()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  const chatProvider = info?.config.models.roles.chat?.split('/')[0] || 'deepseek'
  const judgeProvider = info?.config.models.roles.judge?.split('/')[0] || 'typesafe'
  const chatStatus = info?.providerKeys.find((item) => item.provider === chatProvider)
  const judgeStatus = info?.providerKeys.find((item) => item.provider === judgeProvider)
  const chatReady = chatStatus ? !chatStatus.requiresKey || chatStatus.hasKey : chatProvider === 'deepseek' && hasMain
  const judgeReady = judgeStatus ? !judgeStatus.requiresKey || judgeStatus.hasKey : judgeProvider === 'typesafe' && hasJev
  const chatProviderName = info?.config.models.providers[chatProvider]?.name ?? chatProvider
  const editChatKey = info && (
    chatProvider === 'deepseek' ? chatStatus?.requiresKey !== false :
      chatStatus?.requiresKey && (chatStatus.managedBy === 'catalog' || chatStatus.managedBy === 'provider')
  )

  const saveVoiceKey = async (key: string): Promise<Result> => {
    if (!realtime) return { ok: false, error: '无法读取语音配置，请重新打开快速设置' }
    if (!realtime.providerLabel) {
      const connection = await window.zhiliao.configureRealtimeConnection({})
      if (!connection.ok) return connection
    }
    const result = await window.zhiliao.setProviderKey(REALTIME_PROVIDER_ID, key)
    if (result.ok) await refresh()
    return result
  }

  return (
    <div className="setup-flow">
      <section className="setup-main">
        <div className="setup-heading">
          <div>
            <h3>连接主模型</h3>
            <p>配置后就可以开始文字聊天。自动判断、语音通话和系统权限都可以跳过。</p>
          </div>
          <span className={chatReady ? 'pill pill--ok' : 'pill'}>{chatReady ? '已配置' : '待配置'}</span>
        </div>
        {editChatKey && (
          <KeyField
            key={chatProvider}
            label={chatProviderName + ' API Key'}
            saved={chatReady}
            getKeyUrl={getProviderPreset(chatProvider)?.keyUrl ?? (chatProvider === 'deepseek' ? 'https://platform.deepseek.com/' : undefined)}
            onSave={async (key) => {
              const result = chatProvider === 'deepseek'
                ? await window.zhiliao.setApiKey(key)
                : await window.zhiliao.setProviderKey(chatProvider, key)
              await refresh()
              return result
            }}
            onTest={() => window.zhiliao.testKey()}
          />
        )}
        <div className="setup-actions">
          {chatReady && (
            <button className="btn btn--primary btn--sm" onClick={() => void window.zhiliao.showPanel()}>
              开始聊天
            </button>
          )}
          <button className="btn btn--ghost btn--sm" onClick={() => onNavigate('models/keys')}>
            {chatProvider === 'deepseek' ? '添加或切换模型' : '管理当前模型 · ' + chatProviderName}
          </button>
        </div>
      </section>

      <SetupStep title="自动判断 · Jev" note="需要知了判断任务完成状态时再设置"
        status={settings.jevEnabled && judgeReady ? '已启用' : judgeReady ? '已配置' : '可选'}
        ok={settings.jevEnabled && judgeReady}>
        {judgeProvider === 'typesafe' && (
          <KeyField
            label="Jev API Key"
            saved={judgeReady}
            getKeyUrl="https://typesafe.ai/"
            onSave={async (key) => {
              const result = await window.zhiliao.setJevKey(key)
              await refresh()
              return result
            }}
            onTest={() => window.zhiliao.jevTest()}
          />
        )}
        <div className="setup-actions">
          {judgeReady && !settings.jevEnabled && (
            <button className="btn btn--primary btn--sm" onClick={() => void patch({ jevEnabled: true })}>
              启用自动判断
            </button>
          )}
          <button className="btn btn--ghost btn--sm" onClick={() => onNavigate('models/jev')}>
            判断模型设置
          </button>
        </div>
      </SetupStep>

      <SetupStep title="语音通话 · 千问" note="想实时通话时再设置，也可以继续用普通语音"
        status={realtime?.ready && realtime.config.enabled ? '已启用' : realtime?.hasKey ? '已保存 Key' : '可选'}
        ok={realtime?.ready && realtime.config.enabled}>
        {realtime && (
          <KeyField
            label="千问实时语音 API Key"
            saved={realtime.hasKey}
            getKeyUrl="https://platform.qianwenai.com/home/api-keys"
            onSave={saveVoiceKey}
          />
        )}
        {realtime?.hasKey && !realtime.ready && <p className="row-desc">{realtime.error}</p>}
        <div className="setup-actions">
          {realtime?.ready && !realtime.config.enabled && (
            <button className="btn btn--primary btn--sm" onClick={() => {
              void window.zhiliao.saveConfig({ voiceRealtime: { enabled: true } }).then((result) => {
                if (result.ok) void refresh()
                else onNote(result.error ?? '启用实时语音失败')
              }).catch(() => onNote('启用实时语音失败'))
            }}>
              启用实时通话
            </button>
          )}
          <button className="btn btn--ghost btn--sm" onClick={() => onNavigate('models/voice')}>
            语音模型与接入地域
          </button>
        </div>
      </SetupStep>

      <SetupStep title={isWindows ? 'Windows 权限' : 'macOS 权限'} note="只用文字聊天可以全部跳过" status="可跳过">
        <PermissionsSettings settings={settings} patch={patch} onNote={onNote} guided />
        <div className="setup-actions">
          <button
            className="btn btn--ghost btn--sm"
            onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
          >
            暂不授权
          </button>
        </div>
      </SetupStep>
    </div>
  )
}
