# 外部进程监督者、版本槽与独立更新器

> 更新注记：应用侧接线已经落地（`src/main/index.ts`、`ipc.ts`、设置页与 `supervisor-bridge.ts`），本文件第 11 节「应用接线尚未完成」是更早轮次的记录。内核版本槽切换复用本监督者管理同一应用版本槽：应用以停止原因 `restart` 退出后，监督者立即重新拉起同一槽，不记版本崩溃也不等待外部更新器；内核自更新本身的机制见 [kernel-self-update.md](archive/kernel-self-update.md)。LaunchAgent 仍需用户显式安装，手工 DMG 覆盖 `/Applications` 与正式签名 / 公证限制仍然有效。

> 对应 [自我感知、自演化与代码工作台计划](archive/self-evolution-and-code-workspace-plan.md) 第三、六、七.5、八、九节与 [自我演化实现记录](archive/self-evolution-implementation.md)。
>
> 范围：常驻外部进程监督者、版本槽安装器、独立签名更新器、应用侧启动握手桥接。内核已有的 `UpdateSupervisor`（当前 / 稳定 / 候选槽、启动握手、观察期、激活、回退、重复失败隔离）是唯一版本状态机，本目录不重复实现状态机。

## 1. 组成

| 文件 | 作用 |
| --- | --- |
| `scripts/supervisor/protocol.ts` | 应用 ↔ 监督者共享的纯协议（握手、候选请求、常量与结构校验）；同时打进应用主进程与监督者产物 |
| `scripts/supervisor/supervisor.ts` | 监督者核心：读取内核状态机、进程托管、握手 / 心跳、观察期、激活、回退、重试、隔离、用户主动停止、请求队列 |
| `scripts/supervisor/main.ts` → `out/supervisor/supervisor.mjs` | 常驻 CLI 入口：参数、单实例锁、日志、SIGTERM / SIGINT |
| `scripts/supervisor/installer.ts` | 版本槽安装器：DMG 挂载 / `.app` 复制、Info.plist 版本、codesign、spctl、sha256、receipts |
| `scripts/supervisor/commands.ts` | 不经过 shell 的命令执行器与 codesign / hdiutil 输出解析；测试可注入假实现 |
| `scripts/supervisor/process-host.ts` | 用 `<app>/Contents/MacOS/知了` 启动 / 停止 / 探测进程；子进程 detached + unref |
| `scripts/supervisor/lock.ts` | `supervisor.lock.json` 单实例锁（O_EXCL + pid 存活检查） |
| `scripts/supervisor/updater.ts` → `out/supervisor/updater.mjs` | 独立更新器：HTTPS 下载或本地 DMG / `.app`、sha256、签名 / 版本核验、装槽、写候选请求、等待确认后退出 |
| `scripts/supervisor/install-launchagent.sh` | 安装 / 卸载用户级 LaunchAgent |
| `scripts/build-supervisor.mjs` | 用 Vite build API 打包成独立 `.mjs`（把 vendor 内核状态机打进产物），生成 `manifest.json` 与 `SHA256SUMS` |
| `src/main/self/supervisor-bridge.ts` | 应用启动握手、心跳、before-quit、版本槽信息读取、委托独立更新器；无监督者环境安全 no-op |
| `src/main/updater.ts` | 新增 `installUpdateViaSupervisor`，保留原有下载、校验、打开 DMG 流程 |
| `src/main/self/update-handoff.ts` | 交接时补充监督者的稳定版本 / 回退位置 / 候选槽字段 |
| `test/update-supervisor.test.ts` | 22 项测试：状态机全流程、安装器、独立更新器、应用桥接；不依赖真实 hdiutil / codesign / 网络（下载用注入的 fetch） |

职责边界：

- **内核**决定要感知什么、为什么改变、改变后如何继续；
- **宿主（桌面应用）**提供真实文件、权限、身份状态和交接；
- **监督者**决定当前哪个已验证版本在运行以及何时回退 / 隔离；
- **独立更新器**决定怎样下载、验证、安装候选版本并排队请求；
- **候选版本不能自己宣布激活成功**，只能写握手，由监督者根据内核自检与观察期推进。

## 2. 目录结构

默认根目录（与桌面应用 `userData` 对齐）：

```
~/Library/Application Support/知了/supervisor/
```

可用 `--root <dir>` 或环境变量 `ZHILIAO_SUPERVISOR_ROOT` 覆盖。

```
supervisor/
├── state.json                  # 内核 UpdateSupervisor 管理的版本状态（current / stable / candidate / slots）
├── runtime.json                # 监督者内部运行时（正在运行的进程、切换、重试、停止标记等）
├── current.json                # 当前“正在运行”的槽（候选观察期也算），无进程时删除
├── stable.json                 # 内核记录的上一稳定槽镜像（用于展示与回退核对）
├── versions/<slotId>/知了.app   # 不可变版本槽（只追加，不覆盖）
├── handshake/<slotId>.json     # 应用写出的启动握手 / 心跳 / stopping
├── requests/<id>.json          # 独立更新器写出的候选请求队列
├── requests/done/<id>.json     # 监督者处理结果（accepted / rejected）
├── requests/invalid/           # 无法解析的请求（不会被当成候选）
├── receipts.json               # 每次安装 / 失败安装的凭据（最近 200 条）
├── downloads/                  # 独立更新器下载缓存
├── logs/
│   ├── supervisor.log          # 监督者自身日志
│   ├── app-<slot>.log          # 由监督者启动的应用 stdout/stderr
│   └── launchd.*.log           # LaunchAgent 标准输出 / 错误
├── runtime/                    # 可选：LaunchAgent 安装脚本复制的监督者 .mjs 运行时
├── tmp/                        # DMG 挂载点与临时文件
└── supervisor.lock.json        # 单实例锁（pid + 启动时间）
```

**`state.json` 与 `current.json` 的区别**：`state.json` 是内核版本状态机的权威来源，`current` 表示已验证的当前版本；`current.json` 表示此刻由监督者启动并正在运行的槽，候选观察期间 `state.current` 仍是上一稳定版本，而 `current.json` 指向候选（`role: "candidate"`）。界面展示版本槽状态应读 `state.json`（或使用 `supervisorInfo()`）。

## 3. 监督者启动与 LaunchAgent

### 3.1 构建与手工启动

```bash
npm run build:supervisor          # 等价于 node scripts/build-supervisor.mjs
# 产物：out/supervisor/{supervisor.mjs,updater.mjs,manifest.json,SHA256SUMS,chunks/...}

# 首次启动：把已安装应用登记为当前 / 稳定槽（已有状态时会忽略 --app）
node out/supervisor/supervisor.mjs --app "/Applications/知了.app"
# 或指定根目录
node out/supervisor/supervisor.mjs --root "$HOME/Library/Application Support/知了/supervisor" --app "/Applications/知了.app"
```

常用参数：

| 参数 | 说明 |
| --- | --- |
| `--root <dir>` | 监督者根目录；默认 `$ZHILIAO_SUPERVISOR_ROOT` 或 `~/Library/Application Support/知了/supervisor` |
| `--app <path>` | 首次运行（没有 current / stable）时登记的外部 `.app`；已有状态时忽略 |
| `--app-version <x.y.z>` | 外部应用版本；省略时用 PlistBuddy 读 Info.plist |
| `--app-user-data-dir <dir>` | 传给被管理应用的 `--user-data-dir`（用于隔离测试 / 多实例；默认使用应用自己的 userData，生产环境无需设置） |
| `--force-start` | 清除持久化的用户停止 / halt 标记与重试计划，强制恢复自动管理 |
| `--request-start` | 不启动常驻进程，只写一个 `start` 请求（清除用户停止标记） |
| `--once` | 初始化并 tick 一次后退出（不会杀死已启动的应用；适合诊断） |
| `--poll-ms <ms>` | 轮询间隔，默认 1000 |
| `--observation-ms <ms>` | 观察期；首次初始化 state 时写入，默认 10 分钟 |
| `--max-failures <n>` | 同一候选连续失败达到多少次后隔离，默认 3 |
| `--handshake-timeout-ms <ms>` | 启动握手超时，默认 90000 |
| `--heartbeat-stale-ms <ms>` | 握手心跳超时，默认 90000 |
| `--retry-delay-ms <ms>` | 候选失败回退后到下次重试的等待，默认 60000 |
| `--stop-timeout-ms <ms>` | 更新切换时等待应用退出的时间（先 SIGTERM，超时再 SIGKILL），默认 30000 |
| `--update-wait-ms <ms>` | 应用为更新停止后等待候选请求的时间，默认 5 分钟 |
| `--kernel-service-root <dir>` | 内核服务状态目录，默认 `<root>/../kernel-service`（用于识别 `stopReason`） |
| `--quiet` | 不向 stdout 打日志（仍写 `logs/supervisor.log`） |

`SIGTERM` / `SIGINT`：监督者优雅退出，释放单实例锁，**不杀死正在运行的知了，也不把这次停止当成版本故障**；LaunchAgent 以 `SuccessfulExit=false` 配置为异常退出时重启，但正常停止（退出码 0）不会重启。应用子进程 detached + unref，监督者重启后会从 `runtime.json` 接管仍存活的 pid。

### 3.2 LaunchAgent 安装（推荐）

```bash
node scripts/build-supervisor.mjs
scripts/supervisor/install-launchagent.sh
# 或：npm run supervisor:launchagent
# 显式指定运行时 / 应用：
scripts/supervisor/install-launchagent.sh \
  --node "/Applications/知了.app/Contents/MacOS/知了" \
  --app "/Applications/知了.app"
```

脚本会：

1. 把 `out/supervisor/` 复制到 `~/Library/Application Support/知了/supervisor/runtime/`（监督者运行时不随 `/Applications` 内应用文件被替换而立即变化）；
2. 写 `~/Library/LaunchAgents/com.eccstartup.zhiliao.supervisor.plist`；
3. 使用应用内 Electron 可执行文件并设置 `ELECTRON_RUN_AS_NODE=1`，所以用户机器不需要额外安装 Node.js；
4. `RunAtLoad=true`、`KeepAlive.SuccessfulExit=false`、`ThrottleInterval=10`。

等价的手工 plist 关键字段：

```xml
<key>ProgramArguments</key>
<array>
  <string>/Applications/知了.app/Contents/MacOS/知了</string>
  <string>/Users/you/Library/Application Support/知了/supervisor/runtime/supervisor.mjs</string>
  <string>--root</string>
  <string>/Users/you/Library/Application Support/知了/supervisor</string>
  <string>--app</string>
  <string>/Applications/知了.app</string>
</array>
<key>EnvironmentVariables</key>
<dict>
  <key>ELECTRON_RUN_AS_NODE</key><string>1</string>
  <key>ZHILIAO_SUPERVISOR_ROOT</key><string>/Users/you/Library/Application Support/知了/supervisor</string>
</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
```

管理：

```bash
launchctl print "gui/$(id -u)/com.eccstartup.zhiliao.supervisor"
tail -f "$HOME/Library/Application Support/知了/supervisor/logs/supervisor.log"
scripts/supervisor/install-launchagent.sh --uninstall
```

**重要**：LaunchAgent 指向的是 `runtime/` 下的 `.mjs` 副本。发布新版本后，如果希望监督者使用新的运行时脚本，需要重新执行安装脚本（或手动更新 `runtime/`）并重启任务；正在运行的监督者进程不会因为 `/Applications/知了.app` 被手工替换而自动加载新代码。

### 3.3 用户停止、停止原因与重启机器

- 应用 `before-quit` 默认写握手 `phase=stopping`、`stopReason=user`；若应用因更新退出，调用桥接的 `stop('update')` 写 `update`；通用关闭写 `shutdown`。
- 监督者读到 `user` / `shutdown` 后设置 `runtime.userStopped` 并持久化，**不会自动拉起**应用；`start` 请求、新的候选请求或 `--force-start` 才会清除。
- 该标记附带系统启动时间近似值（`bootTime`）；重启机器后自动失效，因此 LaunchAgent 登录启动时不会因为上一次关机/退出而拒绝启动应用。
- 应用为更新退出（`stopReason=update` 或内核 service-status 的 `stopReason=update`）会设置 `awaitingUpdate`，在默认 5 分钟内等待候选请求；超时未收到请求则恢复正常管理（可能会重启当前版本）。
- 如果没有桥接握手且内核 service-status 也没有停止原因，进程消失按意外退出处理。

## 4. 启动握手协议

应用仅在被监督者启动时知道自己是版本槽。监督者设置环境变量：

- `ZHILIAO_VERSION_SLOT=<slotId>`
- `ZHILIAO_SUPERVISOR_ROOT=<root>`
- `ZHILIAO_HANDOFF_DIR=<root>/handoff`（可选，供宿主交接使用/诊断）
- `ZHILIAO_SUPERVISOR_LOG_DIR=<root>/logs`

应用写 `<root>/handshake/<slotId>.json`：

```json
{
  "formatVersion": 1,
  "slot": "zhiliao-1.1.0-aaaaaaaaaaaa",
  "pid": 12345,
  "version": "1.1.0",
  "phase": "healthy",
  "verdict": "degraded",
  "detail": "可继续运行，但处于降级：模型服务暂时不可用",
  "rollbackRecommended": false,
  "versionFailures": [],
  "externalFailures": ["模型服务暂时不可用"],
  "degradedReasons": ["模型服务暂时不可用"],
  "updatedAt": 1760000000000,
  "heartbeat": 1760000000000,
  "stopReason": "user"
}
```

| 字段 | 语义 |
| --- | --- |
| `formatVersion` | 当前为 1；格式不合法按“握手缺失”处理 |
| `slot` / `pid` | 必须与监督者启动的槽与进程一致，否则视为无效握手（旧进程残留文件不会污染新进程） |
| `version` | 应用 `app.getVersion()`；对候选要求与版本槽记录一致，不一致按身份失败处理 |
| `phase` | `starting`（尚未自检）/ `healthy` / `degraded` / `stopping` |
| `verdict` | 内核 `runStartupSelfCheck` 的 `healthy` / `degraded` / `failed`；启动前为 `pending` |
| `detail` | 内核自检给出的可读原因 |
| `rollbackRecommended` | **只有新版本自身失败才为 true**；外部服务故障为 false |
| `versionFailures` / `externalFailures` / `degradedReasons` | 内核分层自检的三类失败；外部失败只降级 |
| `updatedAt` / `heartbeat` | 状态变化与心跳时间；默认 15 秒心跳（10~30 秒内），观察期监督者检查新鲜度 |
| `stopReason` | 仅 `phase=stopping`：`user` / `update` / `shutdown` |

应用侧（`src/main/self/supervisor-bridge.ts`）：

```ts
const bridge = startSupervisorBridge()   // 无 ZHILIAO_VERSION_SLOT 时 active=false 的 no-op
// bridge.active / bridge.root / bridge.slot / bridge.ready
// bridge.handshake() 读取当前内存中的握手
// 更新路径或特定退出路径：bridge.stop('update' | 'shutdown' | 'user')
```

启动流程：

1. 应用启动后同步写 `phase=starting`（`verdict=pending`）；
2. 异步执行 `runDesktopStartupSelfCheck()`（可测试时通过 `startSupervisorBridge({ selfCheck })` 注入）；
3. 写 `phase=healthy`（verdict=healthy）或 `phase=degraded`（verdict=degraded/failed，并带 `rollbackRecommended` 与三类失败）；
4. 每 15 秒更新 `updatedAt` 与 `heartbeat`（`ZHILIAO_HANDSHAKE_HEARTBEAT_MS` 可覆盖）；
5. 主进程 `before-quit` 自动写 `phase=stopping`、`stopReason=user`。若 `stop` 已被显式调用（如更新路径先 `stop('update')`），后续 before-quit 不再覆盖。

若启动自检抛异常，桥接写 `phase=degraded`、`rollbackRecommended=false`，并把原因放进 `externalFailures`：**这是降级，不误判为版本故障**。

监督者判定规则（只依据以下事实，不解释模型自述）：

- 候选握手 `rollbackRecommended=true` 或 `versionFailures` 非空 → `reportCandidateHealth()`，按失败计数回退 / 隔离；
- 握手缺失、损坏、版本 / pid 不匹配，超过启动握手超时 → 按“无法确认身份状态”记一次版本失败；
- 观察期内进程消失或握手心跳超过 `heartbeatStaleMs` → 记一次失败并回退；
- 健康或仅外部降级 → 首次进入观察期；观察期结束且进程存活、心跳新鲜 → 监督者调用 `promoteCandidate()`（应用自己不能激活）；
- 活动版本握手 `rollbackRecommended` / `versionFailures` 非空 → `reportActiveHealth()`；有上一稳定版本则回退，否则标记失败并 halt，不假回退；
- 外部服务故障只表现为 `degraded`、`rollbackRecommended=false`，不会触发回退；
- 同一候选连续失败达到 `maxCandidateFailures`（默认 3）→ 状态机隔离，后续请求被拒绝。

## 5. 监督循环与版本切换

1. **启动 / 接管**：读取 `state.json`；若没有 current 但有 stable，用稳定槽恢复 current；若两者都没有且传了 `--app`，把该 `.app` 登记为当前 / 稳定槽。`runtime.json` 中仍存活的应用进程会被接管，不会重复启动。
2. **候选请求**：独立更新器把 `requests/<id>.json` 写入队列；监督者轮询处理，登记 `registerCandidate()`，校验路径必须位于 `versions/<slotId>/知了.app`，拒绝隔离槽 / 稳定槽 / 越界路径。
3. **切换当前版本**：向正在运行的当前进程发送 `SIGTERM`（应用可完成安全点退出），超过 `stopTimeoutMs` 发送 `SIGKILL`；确认退出后启动候选并 `noteLaunch()`。
4. **启动握手与观察期**：候选启动后写入握手；监督者读取并调用状态机。首次健康 / 仅降级 → `observing`；观察期默认 10 分钟；期间检查进程存活与心跳新鲜度。
5. **激活**：观察期满且健康 → `promoteCandidate()`；`state.current` 变为候选，`state.stable` 保留上一稳定槽，`current.json` 变为该槽，候选进程继续运行但角色改为 current。
6. **候选失败**：`reportCandidateHealth()` 增加 `consecutiveFailures`；未达上限时 `rollbackCandidate()`（当前 / 稳定槽不变），监督者杀掉失败候选、回退启动稳定槽，并在 `retryDelayMs`（默认 60 秒）后重试（再次停稳定槽、起候选）；达到上限时 `quarantineSlot()` 隔离，候选不再自动重试。
7. **活动版本失败**：`reportActiveHealth()`；有上一稳定版本时 `rollback` 并启动稳定版本；若失败的就是稳定版本自身（`stable === id`），状态机返回 `none`，监督者标记 `halt` 并停止自动重启，**不会把另一个版本伪装成回退目标**。
8. **连续崩溃**：活动进程意外退出累计达到 `maxCandidateFailures` 次（同一稳定运行超过观察期或收到健康握手会清零），调用 `reportActiveHealth()` 尝试回退稳定版本；没有可回退版本时 halt。
9. **单实例**：`supervisor.lock.json` 用 `O_EXCL` 创建，持有者 pid 仍存活时第二个监督者直接退出（退出码 0，不抢锁）。

## 6. 版本槽安装器

`VersionSlotInstaller`（`scripts/supervisor/installer.ts`）只负责安装与核验，不启动应用、不决定健康：

- 输入：DMG 或已解包 `.app`，目标 `slotId`，预期 `version`，DMG 必须提供 `sha256`（裸 hex 或 `sha256:` 前缀）；
- 目标必须不存在：`versions/<slotId>/` 不可变，已存在则拒绝覆盖；
- DMG：`hdiutil attach -nobrowse -readonly -noverify -mountpoint <tmp> <dmg>` → 找 `知了.app`（或唯一 `.app`）→ `ditto` 复制到临时 staging → `hdiutil detach`（失败时 `-force`）；任何失败路径都会尝试 detach 并清理 staging；
- 已解包 `.app`：`ditto` 复制到 staging；不能按单文件 sha256 核验，因此拒绝传 `--sha256`；
- 校验：
  - `Info.plist` 的 `CFBundleShortVersionString` 与预期一致，`CFBundleIdentifier` 为 `com.eccstartup.zhiliao`；
  - `codesign --verify --deep --strict <app>`；
  - `codesign -dv --verbose=4` 解析 `Identifier` / `TeamIdentifier` / `Authority`；`requireTeamId` 时要求 Developer ID TeamIdentifier 完全一致（ad-hoc / 自签名会被拒绝）；
  - `spctl --assess --type execute --verbose=4`：策略 `warn`（默认，执行并记录，失败只警告）/ `skip`（跳过但记录）/ `require`（失败即拒绝）；
  - DMG 的 `sourceSha256` 与提供的摘要一致；
- 成功后 `rename(stagingDir, versions/<slotId>)`，追加 receipt；
- 失败同样追加一条 `ok:false` 的 receipt，保留原因与已完成的检查步骤；
- `receipts.json` 格式：`{ formatVersion: 1, receipts: [ ... ] }`，保留最近 200 条。

**spctl 默认 warn 的原因**：本仓库当前 `scripts/adhoc-sign.sh` 使用本地自签名 / ad-hoc，未公证的应用无法通过 `spctl`。安装器仍执行并记录结果；正式发布必须使用 Developer ID 签名 + 公证（`scripts/notarize.sh`），并通过 `--spctl-policy require` 或 `ZHILIAO_UPDATE_SPCTL_POLICY=require` 强制。自签名更新在本地开发可控，但不具备 Gatekeeper 信任，不应作为公开分发方案。

## 7. 独立更新器

产物：`out/supervisor/updater.mjs`。它不属于应用进程，完成安装并写请求后退出。

```bash
# HTTPS 下载（仅 https），sha256 必须提供
node out/supervisor/updater.mjs --url "https://github.com/.../zhiliao-1.1.0-arm64.dmg" \
  --version 1.1.0 --sha256 "<64位hex>" --team-id "<TEAMID>" --spctl-policy require

# 本地 DMG（sha256 或 SHA256SUMS 校验清单二选一）
node out/supervisor/updater.mjs --dmg dist/zhiliao-1.1.0-arm64.dmg \
  --version 1.1.0 --checksum-file dist/zhiliao-1.1.0-arm64.SHA256SUMS

# 已解包 .app（开发 / 测试；不能使用单文件 sha256）
node out/supervisor/updater.mjs --app "/tmp/知了.app" --version 1.1.0
```

公共参数：`--root <dir>`（默认 `$ZHILIAO_SUPERVISOR_ROOT` 或用户监督者根目录）、`--team-id <TEAMID>`（要求 TeamIdentifier 一致）、`--require-team-id`、`--spctl-policy <warn|skip|require>`、`--wait-ms <ms>`（默认 15000）、`--quiet`。最终标准输出包含一行：

```
ZHILIAO_UPDATER_RESULT {"ok":true,"slotId":"...","requestId":"...","outcome":"accepted"|"queued",...}
```

流程：

1. 计算 / 读取预期摘要：`--sha256` 优先，其次 `--checksum-file`（按目标文件名匹配，只有一行时可退化）；DMG / URL 缺摘要直接拒绝；
2. URL 用 Node 内置 `fetch` 流式下载到 `downloads/`（临时 `.part`，边下边算 sha256，完整后 rename；已下载且摘要一致则复用）；仅允许 `https:`；
3. 以版本 + 摘要生成 `slotId = zhiliao-<version>-<sha256前12位>`（`--app` 用路径摘要生成命名空间，仅用于本地开发）；
4. 读取 `state.json`：已隔离槽直接拒绝；已是 current/stable 的槽不重复安装；已有槽且 receipt 摘要 / 版本一致时复用；
5. 调用安装器（版本、codesign、TeamIdentifier、spctl、收据）；任何一步失败返回 `ok:false`；
6. 写 `requests/<id>.json`（`action: activate-candidate`，含 slotId / version / path / requestedAt / pid）；
7. 若 `supervisor.lock.json` 的监督者进程存活，轮询 `requests/done/<id>.json` 直到 `--wait-ms`；accepted 返回成功，rejected 返回失败；超时或监督者未运行返回 `outcome: "queued"`，请求会在监督者下次启动 / 下次 tick 时处理；
8. 退出，不驻留、不成为被更新应用的一部分。

**不信任自述**：更新器不信版本号、bundle id 或 TeamIdentifier 的文本声明；全部来自 `Info.plist` 与 `codesign` 解析，并由安装器再复核。默认 `--team-id` 会强制校验；没有设置时只记录（兼容本地自签）。生产流水线应始终设置，并可配合 `--require-team-id` / `--spctl-policy require`（应用侧通过 `ZHILIAO_UPDATE_TEAM_ID`、`ZHILIAO_UPDATE_REQUIRE_TEAM_ID=1`、`ZHILIAO_UPDATE_SPCTL_POLICY` 传入）。

## 8. 桌面宿主如何调用（接线说明）

主进程接线（`src/main/index.ts` 由主代理负责，本文件不修改）：

1. 在 `app.whenReady()` 中、内核服务启动后调用 `startSupervisorBridge()`，保存返回值。它会在有 `ZHILIAO_VERSION_SLOT` 时自动写启动握手、自检结果与心跳；无环境变量时返回 no-op。
2. `before-quit` 已由桥接自动监听（写 `user`）；更新路径如果希望显式标记为 `update`，在调用 `app.quit()` 或让监督者停止本进程前调用 `bridge.stop('update')`。**`bridge.stop('update')` 必须先于 `app.quit()`，否则 before-quit 会先写 `user`。**
3. 可选地把 `supervisorStatus()` 结果放进现有的 `app:*` 状态 / 自检事件中供设置页展示当前版本槽、上一稳定版本、候选状态、隔离列表与最近回退原因。

IPC / preload 可调用函数（由主代理选择 IPC 名称并接到 renderer）：

```ts
import {
  supervisorStatus,          // 永远有返回值；未启用时 { installed:false, quarantined:[] }
  supervisorInfo,            // 读不到 state / current 时返回 undefined
  startSupervisorBridge,
  prepareSupervisorInstall,  // 应用侧直接委托独立更新器；不负责写交接
  installUpdateWithSupervisor
} from './self/supervisor-bridge'
import {
  installUpdateViaSupervisor, // updater.ts 的包装：失败原因写入日志
  latestDownloadedUpdate,     // 现在额外返回 digest（若有）
  openLatestDownloadedUpdate  // 保留的旧流程
} from './updater'
import { prepareDesktopUpdateHandoff } from './self/update-handoff'
```

建议的 `update:install` 接线方式（保留旧流程）：

```ts
handle('update:install', async () => {
  const pending = latestDownloadedUpdate()
  if (pending) {
    // 1) 先写连续自我交接（包含 unknown external effects），再委托安装。
    const prepared = prepareDesktopUpdateHandoff({
      ...(pending.version ? { version: pending.version } : {}),
      reason: '用户触发监督者版本槽更新',
      ...(pending.version ? { expectedChange: `升级到 ${pending.version} 并继续原有承诺` } : {})
    })
    if (!prepared.ok) console.warn('[知了] 更新交接未完全写入：', prepared.errors.join('；'))
  }
  if (pending?.version) {
    const delegated = await installUpdateViaSupervisor(pending.path, pending.version, pending.digest)
    if (delegated.delegated) {
      // 已交给监督者 / 独立更新器：成功时监督者会停止当前进程并启动候选；
      // 失败时不要把 DMG 重新打开，直接返回错误让界面提示。
      return { ok: delegated.ok, delegated: true, error: delegated.error, message: delegated.message }
    }
    console.warn('[知了] 监督者不可用，回退打开安装包：', delegated.reason)
  }
  return openLatestDownloadedUpdate()
})
```

要点：

- `installUpdateViaSupervisor(dmgPath, version, digest?)` 返回 `{ ok, delegated, error?, reason?, slotId?, requestId?, outcome?, message? }`；
  - `delegated=false`：非 macOS、监督者未安装（state.json / current.json 不存在）、缺少 `out/supervisor/updater.mjs`、找不到 DMG 等。此时保留 `openLatestDownloadedUpdate()` 打开安装包流程，并记录原因；
  - `delegated=true`：已启动独立更新器；`ok=false` 表示安装 / 签名 / 摘要校验 / 监督者拒绝等失败，不回退打开 DMG；
- 如果应用先 `bridge.stop('update')` 退出再委托，监督者会进入 `awaitingUpdate` 并等待候选请求（默认 5 分钟）；更推荐先委托（更新器安装并排队请求），由监督者向当前应用发送 SIGTERM 完成安全切换；
- 监督者发送 SIGTERM 前，应用必须已完成交接写入；否则应等待 `ready` / 交接完成再触发更新；
- `prepareDesktopUpdateHandoff()` 现在会自动从监督者状态读取 `stable.version` / `stable.path` 填入 `previousStableVersion` / `rollbackLocation`；并接受 `slotId` / `slotPath`，写入 `handoff.candidate` 的附加 JSON 字段（`candidate.slotId`、`candidate.slotPath`）。内核的 `verifyUpdateHandoff` 会把这些字段纳入摘要校验，旧版本读取时会忽略未知字段；
- 当前版本的来源：桌面应用的 `userData` 仍是 `~/Library/Application Support/知了/`；版本槽中的应用共用同一 userData。**ExecutorLease 保证同一身份同一时刻只有一个实际执行者**；监督者在启动候选前会先停止当前进程，不会让候选与当前同时写同一身份。但本轮尚未实现每个版本槽独立的状态副本 / 隔离凭据，回退依赖旧版本仍能读取被新版本写过的状态与交接快照。

## 9. 构建与发布

- `scripts/build-supervisor.mjs` 用 Vite build API 打包，`noExternal: true` 把 `vendor/zhiliao-core` 的 `UpdateSupervisor` 打进产物；Node 内置模块保持 external。产物不依赖 `node_modules`。
- `package.json`：
  - `build:supervisor`：单独构建；
  - `postbuild`：`electron-vite build` 之后构建监督者（避免输出目录被清理）；
  - `prebuild` 语义保持不变（仅构建桌面 helper）。
- `scripts/package.sh`：`electron-vite build` 后执行 `node scripts/build-supervisor.mjs`，再 `electron-builder --mac --dir`；打包后会检查 `dist/mac-arm64/知了.app/Contents/Resources/supervisor/` 存在 `supervisor.mjs`、`updater.mjs`、`SHA256SUMS`，并运行 `shasum -a 256 -c SHA256SUMS`。手工 DMG 流程保持可用（只是多了这些资源）。
- `electron-builder.yml` 的 `extraResources` 新增 `out/supervisor → supervisor`，因此 DMG / `.app` 的 `Contents/Resources/supervisor/` 包含：
  - `supervisor.mjs`、`updater.mjs`、`chunks/*`、`manifest.json`、`SHA256SUMS`；
  - 它们作为 app bundle 资源被现有 codesign（adhoc 或 Developer ID）覆盖；不需要对 `.mjs` 单独签名。
- `scripts/release-mac.sh`：在原有 `npm run dist`、版本校验、`hdiutil verify` 之后：
  - 校验 app Resources 内的监督者文件与 `SHA256SUMS`；
  - 额外发布 `dist/zhiliao-<version>-arm64-supervisor.tar.gz`（`out/supervisor` 完整归档，可手工安装 / 检查）；
  - 生成 `dist/zhiliao-<version>-arm64.SHA256SUMS`（DMG + supervisor 归档）；
  - 若设置 `ZHILIAO_MANIFEST_SIGN_IDENTITY`，用 `security cms -S` 生成 `SHA256SUMS.sig` 并一起上传；否则明确提示未做 CMS 签名（SHA256SUMS 仍作为完整性清单）；
  - `gh release create/upload` 上传 DMG、supervisor 归档、校验清单与可选签名。
- **公证 / Gatekeeper 限制**：当前 `scripts/adhoc-sign.sh` 的本地自签 / ad-hoc 版本不能通过 Apple 公证，也不能通过 `spctl`。监督者安装器默认 `spctl=warn` 并记录结果，适合本地开发；公开分发必须用 `scripts/notarize.sh` 的 Developer ID + hardened runtime + notarization，并在更新配置中要求 TeamIdentifier 与 spctl（`ZHILIAO_UPDATE_TEAM_ID`、`ZHILIAO_UPDATE_REQUIRE_TEAM_ID=1`、`ZHILIAO_UPDATE_SPCTL_POLICY=require`）。`scripts/release-mac.sh` 目前仍沿用本地发布流程（自签 / ad-hoc 也可推送 GitHub Release），不会自动公证；正式发布建议把 `notarize.sh` 纳入流水线。
- `manifest.json` 记录产物版本、构建时间与每个文件的 sha256 / 大小；`SHA256SUMS` 供 `shasum -a 256 -c` 验证。它们本身在 app bundle 的代码签名封条内；GitHub Release 级校验清单若需独立可信签名，必须配置 Developer ID 身份（CMS 可选）。

## 10. 已验证

在本次变更后实际运行：

```bash
npx vitest run test/update-supervisor.test.ts
# Test Files 1 passed (1); Tests 22 passed (22)

npm run typecheck
# tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json 通过

node scripts/build-supervisor.mjs
# 生成 out/supervisor/{supervisor.mjs,updater.mjs,manifest.json,SHA256SUMS,chunks/installer-*.mjs}
```

测试覆盖：

- 候选登记 → 健康握手 → 观察期未满不激活 → 观察期满激活；
- 候选版本失败 → 回退稳定槽、保留稳定槽记录、延迟重试（新 pid，launchCount 递增）；
- 连续失败达到上限 → 隔离，后续请求拒绝；
- 稳定槽自身失败 → 不假回退，标记失败并 halt；
- 缺失 / 损坏握手超时 → 回退；
- 观察期心跳超时 → 回退；
- 用户主动停止不被重启、`start` 请求恢复、机器重启后清除停止标记；
- 安装器：`.app` / DMG 安装、sha256、版本、codesign、TeamIdentifier、spctl warn / skip / require、失败 receipt、不留下半安装槽；
- 独立更新器：HTTPS URL 流式下载（注入 fetch）+ sha256 校验、拒绝 http、本地 `.app` 装槽 + 候选请求、SHA256SUMS 解析、DMG 缺摘要拒绝；
- 应用桥接：starting → degraded 握手（外部故障不建议回退）、stopping 原因、无 env no-op、`supervisorInfo` / `supervisorStatus`。

测试全部使用临时目录与假命令执行器 / 假进程宿主，不挂载真实 DMG、不调用真实 codesign / hdiutil、不访问网络。**没有真正更新本机应用。**

后续真实接管验证（临时监督者根目录 `/tmp/zh-supervisor` + `--app-user-data-dir` 隔离 userData，不修改本机 LaunchAgent / 当前应用）：监督者登记并启动打包应用、写出健康握手；结束应用进程后监督者重新拉起同一应用槽，应用加载新的内核候选版本槽、完成观察期提升；坏内核自检失败后应用回退上一稳定内核，监督者应用槽仍保持 `current=stable`。详见 [kernel-self-update.md](archive/kernel-self-update.md) 第 8 节。

## 11. 未完成、限制与风险

1. **应用接线尚未由本变更完成**：`src/main/index.ts`、`src/main/ipc.ts`、`src/preload/index.ts`、`src/shared/api.ts` 由主代理接线；当前桌面应用不会自动启动 LaunchAgent，也没有设置页 / IPC 展示版本槽（函数已导出，见第 8 节）。在接线前，手工 DMG 流程仍可用，监督者只会在手工启动后工作。
2. **LaunchAgent 不会自动安装**：需要运行安装脚本或由应用后续提供安装入口；运行时的 `.mjs` 副本位于 `~/Library/Application Support/知了/supervisor/runtime/`，升级运行时后需要重新安装 / 重启任务。
3. **手工 DMG 更新绕过监督者**：如果用户按旧流程把 DMG 里的知了拖入 `/Applications`，`/Applications/知了.app` 被替换，但监督者的 `state.json` 仍指向旧版本槽；监督者已有 current 时会忽略 `--app`。手工 DMG 流程与版本槽流程是两条路径，不能自动互相迁移；迁移 / 重新登记需要额外运维（清理或重建监督者状态），本轮未提供自动迁移。
4. **版本槽没有自动清理**：旧 stable、失败候选、隔离槽、日志、下载缓存会保留；`receipts.json` 仅保留最近 200 条。磁盘回收尚未实现。
5. **候选与当前共用 userData**：已通过顺序切换与单一执行者租约保证不会同时写同一身份，但没有为每个槽复制 / 沙箱化连续自我状态与凭据；回退后的旧版本仍需要能读取（或通过交接恢复）候选写过的状态。这是后续需要补的隔离能力。
6. **观察期后的心跳 / 挂起**：激活并结束观察后，监督者仍会处理握手报告的版本失败和进程退出，但不会仅因活动版本心跳变旧而自动回退（避免把主进程长时间同步工作 / 外部故障误判为版本故障）。观察期内会严格检查心跳新鲜度。
7. **停止超时与 SIGKILL**：更新切换默认等待 30 秒（应用 before-quit 要清理脚本 / MCP / 长连接）；如果清理超过该时间，监督者会 SIGKILL，可能留下子进程或未写完的交接。应在应用侧确保更新路径先写完交接再让监督者停止本进程，并可通过 `--stop-timeout-ms` 调整。
8. **签名默认强度**：独立更新器默认 `spctl=warn`、TeamIdentifier 可选，以兼容当前本地自签名发布；公开分发必须配置 `ZHILIAO_UPDATE_TEAM_ID`、`ZHILIAO_UPDATE_REQUIRE_TEAM_ID=1`、`ZHILIAO_UPDATE_SPCTL_POLICY=require`，并完成 Developer ID 签名 + 公证。否则恶意 / 未公证应用可能通过 codesign 自签校验。
9. **独立更新器从应用内 Electron 二进制运行**：LaunchAgent 与更新器都依赖 `/Applications/知了.app/Contents/MacOS/知了` 以 `ELECTRON_RUN_AS_NODE=1` 运行；应用被移动 / 删除或系统限制 Electron 运行时，监督者 / 更新器会启动失败。可在 LaunchAgent 中用 `--node` 指定系统 Node（要求 Node ≥ 20），但用户机器默认没有 Node。
10. **交接附加字段的兼容性**：`handoff.candidate.slotId` / `slotPath` 是桌面在 `UpdateCandidateInfo` 之外写入的附加 JSON 字段；内核当前校验 / 摘要逻辑接受未知字段，但这是扩展约定，不是内核类型的一部分，后续若内核收紧 schema 需要同步。
11. **监督者进程本身故障**：监督者异常退出由 LaunchAgent 重启并从 `runtime.json` 接管存活应用；如果机器断电、LaunchAgent 未启用或被卸载，保活 / 回退能力不存在。单实例锁与文件权限只能防止同一用户下的并行监督者，不构成安全沙箱边界；运行监督者与应用使用同一用户权限，根目录默认 `0700`，依赖 codesign / sha256 / 用户权限做完整性校验。
12. **跨平台**：安装器与进程托管仅面向 macOS（`platform: darwin`、`Contents/MacOS/知了`）。`scripts/supervisor/updater.mjs` 可在其他平台被解析，但安装器会明确拒绝。

## 12. 后续建议

- 桌面设置页增加“版本槽 / 更新”面板，展示 `supervisorStatus()` 并允许用户安装 / 更新 / 卸载 LaunchAgent；
- 在 `update:install` IPC 中按第 8 节接入委托，并保留监督者不可用时打开 DMG 的回退；
- 为版本槽增加状态副本与凭据隔离、旧槽自动回收、安装 / 切换操作审计；
- 正式发布流水线接入 `notarize.sh` 与 `ZHILIAO_UPDATE_TEAM_ID` / `spctl require`，为 SHA256SUMS 配置独立签名身份；
- 评估激活后对活动版本心跳 / 事件循环活性的监控策略（避免误回退）。
