# 知了收件箱

> 读者：维护知了接入层的开发者、智能体、Agent Plugin / Skill 作者。
> 对应当前实现：`src/shared/inbox.ts`、`src/main/proactive/notify.ts`、`src/main/proactive/inbox-feed.ts`、`src/main/agent/runtime-extra-tools.ts`。

## 1. 只有一个收件箱

知了只保留**用户自己的一个收件箱**，界面 / 托盘 / 徽标 / 设置页 / 每日简报都看这一份。不按智能体拆分收件箱，智能体也没有自己的收件箱。

- 智能体之间聊天走**消息中心**（会话线程、任务和上下文），不进收件箱。
- 收件箱只服务于“需要用户看到或处理的事”和“用户事后回看的结果”。
- 旧版本按智能体分收件箱留下的记录（`recipient` 以 `agent:` 开头）在新版本读取时会被隐藏，不再出现在用户收件箱里；新代码也不再写入这种记录。

## 2. 什么时候写进收件箱

| 事件 | 是否自动 | 说明 |
| --- | --- | --- |
| 智能体在**对话里**完成任务（完成 / 失败） | 自动 | 任务状态变为完成或失败时，宿主自动把结果写入收件箱，标题「任务完成：<目标>」或「任务失败：<目标>」，摘要为最终结论；不依赖模型调用工具。被用户停止的任务不写。长任务完成时如果结果所在的界面没有被用户看到，再补发一条系统通知。 |
| 智能体有任务之外的补充消息 | `inbox_send` | 智能体主动调用 `inbox_send`，只能写用户收件箱。 |
| 关注任务 / 自动化 / 后台任务 | 沿用原规则 | 关注任务通过 `notify_user` 写提醒，自动化按自己的通知设置，后台任务结束时发通知；都进入同一个收件箱，仍遵守提醒预算、安静时段和摘要。 |
| 后台任务提问 / 确认 | 自动 | `kind: ask`，需要用户回答或确认。 |
| 活动完成、新闻、邮件、订阅、插件产出 | 通过收件箱接口投递 | 默认且唯一目标就是用户收件箱。 |

判断原则：**只有用户需要看、需要处理或之后要回看的内容才进收件箱；智能体之间的聊天和内部工作过程留在消息中心。**

## 3. 统一写入接口（HTTP）

本机接口只监听 `127.0.0.1`，由知了启动时自动拉起。设置 → 主动与自动化 → 提醒与安静 →「收件箱消息接口」会显示当前地址和令牌，也可以点「发送一条测试消息」。

```http
POST http://127.0.0.1:<端口>/v1/inbox
Authorization: Bearer <令牌>
Content-Type: application/json
```

单条消息：

```json
{
  "title": "晨跑完成",
  "summary": "5.2 公里 · 31 分钟",
  "reason": "达到今天的运动目标",
  "evidence": "健身记录 2026-12-28",
  "source": "activity",
  "sourceName": "健身记录",
  "url": "https://example.com/activity/1",
  "priority": "normal",
  "dedupeKey": "fitness:2026-12-28",
  "actions": [{ "label": "查看详情", "kind": "open", "url": "https://example.com/activity/1" }]
}
```

字段：

- `title`：必填，1–160 字。
- `summary`、`reason`、`evidence`：可选，分别最多 2000 / 500 / 1000 字。
- `source`、`sourceName`：来源标识和界面显示的「来自 …」。
- `url`：只接受 http(s)。
- `priority`：`low` / `normal` / `high`。
- `dedupeKey`：收件箱内去重键。
- `actions`：最多 4 个动作；`kind` 只允许 `open` / `complete` / `dismiss` / `snooze` / `act`，`open` 必须带 http(s) 链接。
- `to`：兼容字段，只能省略或写 `shared`；写 `agent:<id>` 或其它值会被拒绝。智能体没有独立收件箱。
- 内部调用还可以带 `agentId`、`taskId`、`watchId`、`briefingId` 作为溯源，不影响收件箱归属。

批量投递用 `{"items":[{...},{...}]}`，每次最多 50 条。`GET /v1/health` 不需要令牌，用来检查接口是否在运行。

行为约定：

- 消息以 `kind: feed` 安静投递：不弹系统通知、不占每日提醒额度、不受安静时段影响，但会进入每日简报；用户可以完成 / 稍后 / 忽略 /「让他去做」。
- 请求体上限 128 KB；每分钟最多 240 次请求；非法 JSON、缺标题、非法链接、非法 `to` 都会被拒绝。
- 令牌和端口保存在数据目录的 `inbox-feed.json`（0600），端口被占用时会自动换一个。
- 清空收件箱（界面或 `notifications:clear`）会清空整个收件箱，包括旧版本遗留的隐藏记录。
- 收件箱顶部有「全部完成」：一键把当前所有待处理提醒标为完成，未确认的承诺候选按「忽略」收尾（不会创建关注任务）；稍后提醒、观察候选和每日简报指针不算待处理，保持原状。

## 4. 智能体工具

智能体只有一个和收件箱相关的工具：

- `inbox_send`：把任务之外的补充消息写进用户收件箱。没有目标参数，也没有“写给自己”或“写给别的智能体”的选项。写共享结果时自动带上当前任务来源和智能体名字作为 `sourceName`。

边界：

- 子代理不能直接写用户收件箱（交给父代理决定）。
- 观察 / 试运行模式不能写收件箱。
- 只读任务不能用 `inbox_send`。
- 没有 `inbox_list` / `inbox_mark`：智能体不能读取或处理用户的收件箱；用户收件箱只给用户看。

智能体之间需要发消息、委托、等待结果，继续用 `call_agent` / `handoff_task` 和消息中心；那套机制不经过收件箱。

任务结束触发规则补充：

- 对话任务状态变成完成或失败时，宿主立即自动写入收件箱一次，同一个 `taskId` 去重。
- 有任务契约或运行达到长任务门槛、并且完成时原对话 / 消息窗口不在焦点时，改成写一条 `kind: system` 的通知并弹系统通知；该通知同样进入收件箱，点击打开收件箱。短任务和用户正在看结果时不弹。
- 被用户停止的对话任务不写收件箱；观察 / 试运行模式和子代理任务也不写。
- 用户已经在聊天窗口看到、或直接点过完成 / 失败的任务结果时，宿主会把同一次任务完成时写入的收件箱提醒自动标为完成（按 `taskId` + `task-completion-shared:` 去重键精确匹配），不再保留小红点；只结清自动完成提醒，不影响 `inbox_send` 的补充消息、提问、承诺和稍后提醒。
- 智能体不需要、也不应该再用 `inbox_send` 重复发送自动完成消息；`inbox_send` 只用于额外的主动消息或补充结果。
- 后台任务（关注任务、自动化、IM、Mission）沿用各自原有的通知规则，不会因为每次定时检查都刷收件箱。

## 5. 插件作者怎么用

Agent Plugin / Skill 的本地进程会自动拿到当前收件箱接口：

| 环境 | 注入的环境变量 |
| --- | --- |
| stdio MCP Server | `ZHILIAO_INBOX_URL`、`ZHILIAO_INBOX_TOKEN` |
| Skill 的 `run_skill_script` 脚本 | 同上（只额外给这几个变量，不扩大原有环境白名单） |
| 获授权的插件 hooks | 同上 |
| streamable-http 的远端 MCP Server | 不注入（它不在本机进程里）；需要时让用户自行提供，或在自己的本地 stdio Server 里转发 |

- `ZHILIAO_INBOX_URL` 已经包含 `/v1/inbox`，直接 POST 即可。
- `ZHILIAO_INBOX_TOKEN` 是当次运行的令牌；不要写进插件目录、日志或 `SKILL.md`。
- 这两个变量只在知了收件箱接口运行成功时才有值；没拿到时应明确报错或跳过，不要使用写死的地址 / 令牌。
- 变量由宿主在启动子进程时注入，宿主值优先于 `mcp.json` 里同名的 `env` 配置。

Node（MCP Server 或 Skill 脚本）：

```js
if (!process.env.ZHILIAO_INBOX_URL || !process.env.ZHILIAO_INBOX_TOKEN) {
  throw new Error('知了收件箱接口尚未就绪')
}
const res = await fetch(process.env.ZHILIAO_INBOX_URL, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${process.env.ZHILIAO_INBOX_TOKEN}`,
    'content-type': 'application/json'
  },
  body: JSON.stringify({
    title: '日报已生成',
    summary: '今天有 3 条需要关注的事项',
    source: 'plugin',
    sourceName: '我的日报插件',
    dedupeKey: `daily:${new Date().toISOString().slice(0, 10)}`
  })
})
if (!res.ok) throw new Error(`写入收件箱失败：HTTP ${res.status}`)
```

Shell（Skill 脚本里的 curl）：

```sh
curl -fsS -X POST "$ZHILIAO_INBOX_URL" \
  -H "Authorization: Bearer $ZHILIAO_INBOX_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"收到新订阅","summary":"…","source":"rss"}'
```

插件投递的产出都是给用户看的；如果内容需要智能体处理，应该通过 MCP 工具调用或用户与智能体的正常对话完成，不要试图通过收件箱给某个智能体“派活”。

## 6. 读接口边界

- HTTP 接口只提供写入（和健康检查），不提供读取；收件箱只给用户从界面查看。
- 智能体没有读取用户收件箱的工具；它们只负责在合适的时候写入。
- 每日简报、托盘、徽标、设置页和收件箱页面都读同一个收件箱。

## 7. 代码位置

| 职责 | 位置 |
| --- | --- |
| 收件箱分组、计数和旧版智能体收件箱隐藏 | `src/shared/inbox.ts` |
| 记录写入、去重、列表、清除 | `src/main/proactive/notify.ts` |
| HTTP 接口、请求校验、批量和单收件箱目标限制 | `src/main/proactive/inbox-feed.ts` |
| 插件环境变量 | `src/main/proactive/inbox-access.ts` |
| 智能体工具声明 | `src/main/agent/runtime-extra-tools.ts` |
| 工具实现与任务完成自动写入 | `src/main/agent/runtime.ts` |
| 插件接入示例 | `docs/capability-authoring.md` §4.6 |
