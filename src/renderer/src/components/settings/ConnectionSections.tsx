import { useCallback, useEffect, useState } from 'react'
import type { Settings } from '../../../../shared/types'
import { Num, Toggle } from './controls'

interface CapProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote: (text: string) => void
}

export function ImSettings({ settings, patch, onNote }: CapProps) {
  const [channels, setChannels] = useState<
    Array<{
      id: string
      enabled: boolean
      pairedChats: string[]
      status: { state: string; error?: string }
      hasCredential: boolean
      readOnlyRemote?: boolean
      deliver?: { watch: boolean; task: boolean; budget: boolean; ask: boolean }
      meta?: { username?: string }
    }>
  >([])
  const [tgToken, setTgToken] = useState('')
  const [fsAppId, setFsAppId] = useState('')
  const [fsSecret, setFsSecret] = useState('')
  const [pairCodes, setPairCodes] = useState<Record<string, string>>({})
  const [pairLinks, setPairLinks] = useState<Record<string, string>>({})

  const refresh = useCallback(() => {
    void window.zhiliao
      .channelsList()
      .then((c) => setChannels(c as typeof channels))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'channel:status') refresh()
    })
    return off
  }, [refresh])

  return (
    <section className="sec">
      <h2>IM 接入（Telegram / 飞书）</h2>
      <div className="im-guide">
        <div>
          <strong>Telegram 三步</strong>
          <p>
            1. 在 Telegram 打开 @BotFather 创建 Bot 并复制 Token；2. 粘贴到下面点「保存并测试」；
            3. 生成配对码后在 Telegram 私聊机器人发送 /pair 配对码（或直接点配对链接）。
          </p>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.openExternal('https://t.me/BotFather')}
          >
            打开 @BotFather
          </button>
        </div>
        <div>
          <strong>飞书三步</strong>
          <p>
            1. 在飞书开放平台创建企业自建应用，开启机器人、消息收发权限与长连接事件订阅；
            2. 复制 App ID / App Secret 保存并测试；3. 在飞书私聊机器人发送 /pair 配对码。
          </p>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.openExternal('https://open.feishu.cn/app')}
          >
            打开飞书开放平台
          </button>
        </div>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">远程只读模式</div>
          <div className="row-desc">
            开启后 IM 发起的任务不能操作 UI / 写文件 / 执行命令；本机对话不受影响
          </div>
        </div>
        <Toggle
          value={settings.im.remoteReadOnly}
          onChange={(v) => void patch({ im: { ...settings.im, remoteReadOnly: v } })}
        />
      </div>
      <div className="key-row">
        <input
          className="input"
          type="password"
          placeholder="Telegram Bot Token（从 @BotFather 复制）"
          value={tgToken}
          onChange={(e) => setTgToken(e.target.value)}
        />
        <button
          className="btn btn--primary btn--sm"
          onClick={() => {
            const token = tgToken.trim()
            if (!token) {
              onNote('先粘贴 Telegram Bot Token')
              return
            }
            void (async () => {
              await window.zhiliao.channelSave({ id: 'telegram', enabled: true })
              await window.zhiliao.channelSetSecrets('telegram', { token })
              const r = await window.zhiliao.channelTest('telegram')
              setTgToken('')
              onNote(
                r.ok
                  ? `Telegram Bot 已连接${r.username ? `：@${r.username}` : ''}`
                  : `Token 已加密保存，但连接失败：${r.error ?? '未知错误'}`
              )
              refresh()
            })()
          }}
        >
          保存并测试
        </button>
      </div>
      <div className="key-row">
        <input
          className="input"
          placeholder="飞书 App ID"
          value={fsAppId}
          onChange={(e) => setFsAppId(e.target.value)}
        />
        <input
          className="input"
          type="password"
          placeholder="飞书 App Secret"
          value={fsSecret}
          onChange={(e) => setFsSecret(e.target.value)}
        />
        <button
          className="btn btn--primary btn--sm"
          onClick={() => {
            if (!fsAppId.trim() || !fsSecret.trim()) {
              onNote('先填写飞书 App ID 和 App Secret')
              return
            }
            void (async () => {
              await window.zhiliao.channelSave({ id: 'feishu', enabled: true })
              await window.zhiliao.channelSetSecrets('feishu', {
                app_id: fsAppId.trim(),
                app_secret: fsSecret.trim()
              })
              const r = await window.zhiliao.channelTest('feishu')
              setFsAppId('')
              setFsSecret('')
              onNote(
                r.ok ? '飞书凭据已验证' : `凭据已加密保存，但验证失败：${r.error ?? '未知错误'}`
              )
              refresh()
            })()
          }}
        >
          保存并测试
        </button>
      </div>
      {channels.map((c) => (
        <div className="row" key={c.id}>
          <div className="row-main">
            <div className="row-label">
              {c.id}{' '}
              <span
                className={`pill ${c.status?.state === 'connected' ? 'pill--ok' : c.status?.state === 'error' ? 'pill--warn' : ''}`}
              >
                {c.status?.state ?? (c.enabled ? 'connecting' : 'disabled')}
              </span>
              {c.status?.error ? <span className="row-desc"> {c.status.error}</span> : null}
            </div>
            <div className="row-desc">
              已配对 {c.pairedChats.length} 个私聊
              {pairCodes[c.id] ? ` · 配对码 ${pairCodes[c.id]}（5 分钟内有效）` : ''}
            </div>
            {c.id.startsWith('telegram') && c.meta?.username && (
              <div className="row-desc">
                机器人：@{c.meta.username}{' '}
                <button
                  className="link"
                  onClick={() =>
                    void window.zhiliao.openExternal(`https://t.me/${c.meta?.username}`)
                  }
                >
                  在 Telegram 打开
                </button>
              </div>
            )}
            {pairCodes[c.id] && (
              <div className="row-desc">
                {c.id.startsWith('feishu')
                  ? `在飞书私聊机器人发送：/pair ${pairCodes[c.id]}`
                  : `在 Telegram 私聊机器人发送：/pair ${pairCodes[c.id]}`}
                {pairLinks[c.id] && (
                  <>
                    {' · '}
                    <button
                      className="link"
                      onClick={() => void window.zhiliao.openExternal(pairLinks[c.id])}
                    >
                      一键打开机器人并配对
                    </button>
                  </>
                )}
              </div>
            )}
            <div className="row-desc">
              {(
                [
                  ['watch', '关注提醒'],
                  ['task', '任务结果'],
                  ['budget', '预算提示'],
                  ['ask', '提问/确认']
                ] as const
              ).map(([k, label]) => (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={c.deliver?.[k] !== false}
                    onChange={(e) =>
                      void window.zhiliao
                        .channelSave({
                          id: c.id,
                          deliver: {
                            watch: c.deliver?.watch ?? true,
                            task: c.deliver?.task ?? true,
                            budget: c.deliver?.budget ?? true,
                            ask: c.deliver?.ask ?? true,
                            [k]: e.target.checked
                          }
                        })
                        .then(refresh)
                    }
                  />
                  {label}{' '}
                </label>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={c.readOnlyRemote === true}
                  onChange={(e) =>
                    void window.zhiliao
                      .channelSave({ id: c.id, readOnlyRemote: e.target.checked })
                      .then(refresh)
                  }
                />
                远程只读
              </label>
            </div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao
                .channelTest(c.id)
                .then((r) => onNote(r.ok ? `连接成功：${r.detail ?? ''}` : r.error ?? '失败'))
            }
          >
            测试
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.channelPairCode(c.id).then((r) => {
                if (r.ok && r.code) {
                  setPairCodes((cur) => ({ ...cur, [c.id]: r.code! }))
                  if (r.link) {
                    setPairLinks((cur) => ({ ...cur, [c.id]: r.link! }))
                    void window.zhiliao.copy(r.link)
                    onNote('配对码已生成，配对链接已复制')
                  } else {
                    onNote(`配对码已生成：/pair ${r.code}`)
                  }
                } else {
                  onNote(r.error ?? '失败')
                }
              })
            }
          >
            生成配对码
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.channelToggle(c.id, !c.enabled).then(refresh)}
          >
            {c.enabled ? '停用' : '启用'}
          </button>
          <button
            className="btn btn--danger btn--sm"
            onClick={() => void window.zhiliao.channelDelete(c.id).then(refresh)}
          >
            删除
          </button>
        </div>
      ))}
      <div className="row-actions">
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => void window.zhiliao.channelSave({ id: 'telegram', enabled: true }).then(refresh)}
        >
          添加 Telegram 渠道
        </button>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => void window.zhiliao.channelSave({ id: 'feishu', enabled: true }).then(refresh)}
        >
          添加飞书渠道
        </button>
      </div>
    </section>
  )
}

export function CapabilityPackSection({ onNote }: CapProps) {
  return (
    <section className="sec">
      <h2>能力包</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">导出 / 导入 Skills + MCP 配置</div>
          <div className="row-desc">
            本地 JSON 能力包；不包含 MCP 密钥、OAuth token 和运行记录。导入的 MCP 服务器默认停用，需手动启用。
          </div>
        </div>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() =>
            void window.zhiliao.capabilityPackExport().then((r) => {
              onNote(r.ok ? `已导出：${r.path ?? ''}` : r.error ?? '导出失败')
            })
          }
        >
          导出能力包
        </button>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => {
            if (!window.confirm('导入能力包会新增 Skills 和停用状态的 MCP 服务器，继续？')) return
            void window.zhiliao.capabilityPackImport().then((r) => {
              if (!r.ok) {
                onNote(r.error ?? '导入失败')
                return
              }
              const skipped =
                (r.skippedSkills?.length ?? 0) + (r.skippedServers?.length ?? 0)
              onNote(
                `导入 Skills ${r.importedSkills?.length ?? 0} 个、MCP ${r.importedServers?.length ?? 0} 个；跳过 ${skipped} 项`
              )
            })
          }}
        >
          导入能力包
        </button>
      </div>
    </section>
  )
}

export function PetNetSettings({ settings, patch }: CapProps) {
  const setPetNet = (p: Partial<Settings['petNet']>): void => {
    void patch({ petNet: { ...settings.petNet, ...p } })
  }

  return (
    <section className="sec">
      <h2>子代理宠物网</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">子代理宠物网</div>
          <div className="row-desc">子代理显示为桌面宠物与动态连线；完成后立即撤下；关闭后子代理继续运行</div>
        </div>
        <Toggle
          value={settings.petNet.enabled}
          onChange={(v) => setPetNet({ enabled: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">显示动画</div>
          <div className="row-desc">关闭后舞台静默，不再有连线与状态动画</div>
        </div>
        <Toggle
          value={settings.petNet.showAnimations}
          onChange={(v) => setPetNet({ showAnimations: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">只读子代理并发上限</div>
          <div className="row-desc">默认 3（最多 8）；子代理不能嵌套派生</div>
        </div>
        <Num
          value={settings.petNet.maxConcurrentReadonly}
          min={1}
          max={8}
          onChange={(v) => setPetNet({ maxConcurrentReadonly: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">允许子代理互发消息</div>
          <div className="row-desc">消息默认每子代理最多 5 条</div>
        </div>
        <Toggle
          value={settings.petNet.allowPeerMessages}
          onChange={(v) => setPetNet({ allowPeerMessages: v })}
        />
      </div>
      <details className="set-advanced">
        <summary>舞台与显示（高级）</summary>
        <div className="row">
          <div className="row-main">
            <div className="row-label">节点大小</div>
            <div className="row-desc">子代理宠物节点边长（px）</div>
          </div>
          <Num
            value={settings.petNet.nodeSize}
            min={40}
            max={96}
            onChange={(v) => setPetNet({ nodeSize: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">失败提示时长</div>
            <div className="row-desc">失败节点停留多久（ms）</div>
          </div>
          <Num
            value={settings.petNet.failureHintMs}
            min={0}
            max={10000}
            onChange={(v) => setPetNet({ failureHintMs: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">舞台尺寸</div>
            <div className="row-desc">透明舞台跟随主宠物；无子代理时自动隐藏（宽 / 高，px）</div>
          </div>
          <div className="row-actions">
            <Num
              value={settings.petNet.stageWidth}
              min={400}
              max={2000}
              onChange={(v) => setPetNet({ stageWidth: v })}
            />
            <Num
              value={settings.petNet.stageHeight}
              min={300}
              max={1600}
              onChange={(v) => setPetNet({ stageHeight: v })}
            />
          </div>
        </div>
      </details>
    </section>
  )
}
