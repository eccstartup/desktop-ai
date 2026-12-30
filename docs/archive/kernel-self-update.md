# 自包含内核自更新、插件闭环与本地客户端 API

> 对应 [剩余待办](../remaining-todos.md) 的 P0 自我更新闭环、P0 凭据与独立运行时 API、P1 进度 / 集成验证 / 手动反思 / 获取预算，以及 P2 的部分扩展管理与事件源能力。
> 内核侧机制在独立仓库 `zhiliao-core`（当前快照见 [README](../../README.md) 与 `vendor/zhiliao-core.snapshot.json`）。

## 1. 内核与桌面宿主的边界

| 位置 | 作用 |
| --- | --- |
| `vendor/zhiliao-core/src/self/kernel-update.ts` | 内核自更新唯一权威状态机：清单校验、本机 Ed25519 签名 / 验签、版本槽状态、候选选择、观察期提升与回滚 |
| `vendor/zhiliao-core/src/kernel.ts` | 宿主 API 契约版本 `KERNEL_API_VERSION`、兼容常量与最小内核自检 `runKernelSelfCheck` |
| `vendor/zhiliao-core/tools/kernel-builder.mjs` | 应用内编译器：TypeScript 编译内核源码、运行内核全部测试、生成清单与可版本化 ESM 产物 |
| `scripts/build-kernel.mjs` | 构建默认 bundle，并把源码副本、测试、构建器、Node 26 / TypeScript / `@types/node` 工具链放进 `out/kernel/` |
| `src/main/bootstrap.ts` | 稳定引导入口：设定应用名 → 安装内核解析钩子 → 预加载并自检版本槽 → 再加载宿主 `index.js` |
| `src/main/kernel/loader.ts` | 把 `zhiliao-kernel/*` 请求映射到 `userData/kernel/versions/<slot>/dist/*`；构建失败时候选回退稳定槽 |
| `src/main/kernel/manager.ts` | 桌面接线：受管源码读写、调用固定构建器、签名 / 验证、设置更新交接、重启、扩展兼容性和观察期 |
| `src/main/agent/tools/kernel-tools.ts` | 模型工具：`kernel_status/list/read/write/build/activate/rollback/restart` |
| `src/renderer/.../EvolutionSettings.tsx` | 设置页「可替换内核」面板与「立即反思一次」按钮 |

桌面主进程构建时，`vendor/zhiliao-core` 的导入被外部化为 `zhiliao-kernel/*`，不再打进 `out/main` 的普通业务 chunk；唯一例外是 `self/kernel-update.ts` 被内联为稳定引导的一部分，保证版本槽校验和回退不依赖被加载的内核。这样切换内核只写 `userData/kernel/`，不重建、不覆盖 Electron 二进制。

## 2. 运行数据布局

```
~/Library/Application Support/知了/kernel/
├── state.json                 # current / stable / candidate / slots / observation / lastBuild / lastRollbackReason
├── signing-key.json           # 本机固定 Ed25519 私钥（0600）
├── trusted-key.json           # 稳定宿主信任的公钥
├── source/                    # 首次启动从 Resources/kernel/source 复制的可写内核源码副本
├── versions/<slotId>/         # 不可变版本槽：package.json、dist/**、test/**、manifest.json
├── tmp/                       # 构建临时目录
└── compat-disables.json       # 候选停用的不兼容扩展及原状态，回滚时恢复
```

开发仓库 / Git 工作区不是运行时输入：内核源码、版本槽和状态都在 userData。身份、记忆、连续自我、任务、演化记录继续在桌面 `userData` 的其他路径，内核切换不会覆盖它们。

## 3. 版本槽生命周期

1. **构建**：`kernel_build`（或设置页「构建当前源码」）用 `Resources/kernel/builder.mjs`、随应用携带的 Node 26 与 TypeScript 编译 `kernel/source`，**只在成功时**保留输出；测试失败会返回诊断和日志尾部。
2. **验证与签名**：逐文件计算 sha256，记录源码摘要与 API / 兼容常量；宿主用 `kernel/signing-key.json` 对清单签名。之后再次 `verifyKernelSlot` 验证清单结构、文件哈希、宿主 API 与签名。
3. **激活**：`kernel_activate` 只登记候选版本并写更新交接，不覆盖当前运行版本；随后退出并重启。
4. **稳定引导**：`bootstrap.ts` 在导入宿主前用核心状态机选槽并实际 `require` 内核入口、运行 `runKernelSelfCheck()`。候选加载或自检失败会标记失败并自动回退上一稳定版本；连续尝试失败（默认 2 次）也会隔离候选。
5. **观察期**：候选通过启动自检后写 `observation`，默认 60 秒（可用 `ZHILIAO_KERNEL_OBSERVATION_MS` 缩短），期间通过心跳维持；到期由宿主调用 `promoteKernelCandidate` 提升为 `current/stable`，候选不能自己宣布激活成功。
6. **回滚**：`kernel_rollback` / 自检失败 / 观察期崩溃会回到上一稳定版本并恢复候选停用的扩展；失败版本保留在现场供诊断，不原地覆盖。

`Resources/kernel` 里另有 `default/`（随应用携带的默认内核）作为稳定引导的最终回退。`state.json` 损坏或格式未知时，选槽逻辑不会猜测或覆盖，直接使用默认 bundle 保留原文件。

## 4. 权限与命令边界

- 构建器、测试、编译器、工具链路径与签名钥匙都由宿主固定；模型工具不接收任意命令，也不经过 shell。
- 模型只能读写 `kernel/source` 内的 `.ts / .tsx / .json / .md` 文件；路径越界、符号链接、过大文件、可执行文件等都会被拒绝。
- 工具只在桌面 `chat` / `code` 来源注册，不从 IM、自动化、对等消息或 watch 开放，避免远程触发重启。
- 内核切换不是安全性沙箱：签名使用本机固定本地钥匙（`Zhiliao Local Signing` / 本地 Ed25519），不推送、不发布、不替代正式分发签名。UI / 原生 / 桌面二进制行为变更仍走完整应用更新路径（受信任仓库候选 + 本地固定命令白名单 + 独立更新器 / 监督者），不会由内核版本槽重新编译桌面二进制。
- 内核相关设置：`selfEvolution.autoExecute`、`selfEvolution.autoUpdate` 默认 `false`。第 5–6 层自动演化在没有受信任源码仓库时改用受管内核源码副本；只有用户显式开启 `autoUpdate` 才会自动登记候选并重启，默认只留下已签名版本槽等待用户或下一次对话决定。

## 5. 插件（可执行扩展）纳入同一闭环

- 第 4 层扩展生成 / 隔离验证 / 安装 / 启用 / 重启重新挂载 / 回滚路径保持原有统一手脚契约与审批边界。
- 新内核清单声明 `compatibility.extensionManifestVersions / extensionStateFormatVersions / extensionRunnerProtocols`。新候选激活前，宿主扫描各身份 `extensions/<agent>/state.json` 及活动版本清单：
  - 清单格式版本不在新内核支持范围内，或扩展声明的 `runtime.engines.node` 不满足随应用 Node 26（回退当前 Node）的范围；
  - 明确写成 `disabled`（`needs-config` / `disabledByKernelSlot`）并在获取 / 能力目录里显示原因；
  - 回滚时按 `compat-disables.json` 恢复被候选停用的记录。
- 安装前自动验证只执行清单中只读、无外部副作用用例；写入、联网、凭据用例延迟到批准 / 启用后由 `verifyActiveExtension` 在真实环境运行。获取记录保存每次尝试、模型调用 token / 费用、集成验证、未自动验证行为、停止原因与建议退避时间。

## 6. 桌面凭据与独立运行时 API

### 凭据

- `src/main/extensions/credentials.ts` 用 Electron `safeStorage` 加密，密文写入 `userData/extension-credentials.json`（0600）；键按身份 + 扩展 id + 凭据名隔离。状态接口只返回是否配置，不返回值。
- 设置页「可执行扩展」为每个需要的凭据提供录入 / 轮换 / 清除；宿主在构造扩展运行时策略时解密，只在扩展被授权调用时通过受限子进程消息传入。系统钥匙串加密不可用时拒绝以明文保存。
- 缺少凭据的扩展保持 `enabled=false`、`status=disabled`、`health=needs-config`，不会继续显示为已启用。

### 独立服务客户端 API

- `vendor/zhiliao-core/src/runtime/client-api.ts`：只绑定 `127.0.0.1` 的随机端口，每个请求要求 `Authorization: Bearer <随机 token>`；端点 / token 写在 `runtime/client-api.json`（0600），只在取得单执行者租约后发布。
- `GET /v1/status`：运行时状态与内核服务状态；`GET /v1/events?since=&limit=`：分页读取 `events.jsonl`；`POST /v1/control` 只接受 `{"action":"stop","reason":"user"|"shutdown"}`，不提供任意任务 / 模型 / 扩展安装入口。
- `zhiliao-core service` 默认开启 API（`ZHILIAO_CLIENT_API=0` 可关闭；`ZHILIAO_CLIENT_API_PORT` 指定端口）；客户端断开 / 重连只影响读取，不影响服务。

## 7. 本轮其它已落地能力

- **协作取消与进度**：扩展 runner 支持 `cancel` 消息、`context.signal` 与 `context.progress()`；宿主先发协作取消，经有界宽限后仍强制回收子进程；每次调用最多转发 200 条进度，字段受限；`partial` 部分结果经 `ToolResult.partial` 转发；超时 / 取消仍保留原有失败状态。
- **立即反思**：设置页「立即反思一次」走 `SelfReflectionScheduler.triggerNow()`，不等待空闲阈值、也不要求自动反思开关打开，但仍受最短间隔、每日模型调用预算、运行中任务检查与模型 / 权限配置约束，并计入同一份反思记录与计数。
- **扩展获取成本**：`selfEvolution.acquisitionMaxCallsPerDay`（默认 12）、`acquisitionMaxTokensPerDay`（默认 500000）、`acquisitionMaxCostUsdPerDay`（默认 2）单独约束第 4 层作者模型调用；`growth-budget.json` 按本地日期累计 token / 费用，获取历史显示逐次尝试成本、停止原因与建议退避。
- **按工具启停、图标与状态修复**：扩展清单支持可选 `icon`（png / svg / webp / jpeg，宿主只从已安装版本读取、限制 64KB 并转为 data URL 显示）；扩展条目显示来源 / 签名说明、更新策略（手动 / 本地目录源 / 远程签名源）、支持按工具停用投影（不改权限 / 审批边界）、重装 / 修复（保留原启停状态、不自动批准新增权限）、清理扩展数据、回滚 / 卸载；重装前先重新走统一隔离验证，凭据与生长记录同页展示。发布签名与远程签名更新源的信任边界、`release.json` 格式、签名脚本与远程源限制见 [扩展发布签名与远程更新源](../extension-release-signing.md)。
- **事件源唤醒**：`StandaloneRuntime` 支持 `eventSources.watchPaths` / `debounceMs`（CLI 用 `ZHILIAO_WATCH_PATHS` 配置逗号分隔路径），文件变化只提前唤醒正常 tick，仍受同一权限、预算和单执行者约束。

## 8. 实际验证记录

本轮实际执行：

- 内核仓库：`npm run build` + `node --test test/*.test.mjs`，**76 项通过**（含内核版本槽校验 / 回滚 / 观察期、客户端 API 鉴权、协作取消 / 进度、延迟集成验证、事件源测试）。
- 桌面：`npm run typecheck` 通过；`npm test` **140 个文件通过、689 项通过、3 项按环境跳过**（`input-source.test.ts` 曾因并发原生 helper 偶发失败，单独复跑 3 项通过）。
- 构建：`npm run dist` 生成 `dist/zhiliao-0.19.0-arm64.dmg`（本地自签名）；打包脚本校验 Resources/kernel 与 Resources/supervisor 均在，产物包含默认内核、源码、测试、构建器、Node 26 / TypeScript 工具链。
- 内核完整编译集成测试：`ZHILIAO_KERNEL_REAL_BUILD=1 npx vitest run test/kernel-real-build.test.ts` 通过（应用内构建、修改源码再构建、签名、激活、观察期提升）。
- **打包应用真实内核切换（隔离 `--user-data-dir`）**：
  1. 使用打包应用自带 Node 26 / TypeScript / builder / tests 编译一份带 `runKernelSelfCheck` 标记的候选内核：**75/75 测试通过**，生成 `k-af3a05de360f` 并签名。
  2. 激活后用打包应用重启，标记文件出现 `candidate-kernel-loaded`；日志显示「自检通过，进入 1500ms 观察期」→「通过观察期，已提升为当前稳定版本」；`state.json` 变为 `current=stable=k-af3a05de360f`、无 candidate / observation。
  3. 再构建并激活一份故意让自检失败的内核 `k-098410f704b6`，重启后稳定引导加载失败并回退：`current/stable` 仍是上一稳定版本，候选被标记 `failed`，`lastRollbackReason` 为「内核自检失败：intentional-failure」。
  4. 整个过程中身份目录（`agents.json` 等 userData 数据）没有随内核版本槽被替换。
- **外部监督者真实接管（临时根目录 / 隔离 userData）**：用 `out/supervisor/supervisor.mjs --root /tmp/zh-supervisor --app <打包应用> --app-user-data-dir /tmp/zh-supervisor-userdata` 启动监督者，确认它登记应用槽、启动打包应用并写出健康握手。随后：
  1. 在隔离 userData 里用打包工具链构建并激活带标记的内核候选；结束应用进程后，监督者重新拉起同一应用槽（新 pid），标记文件出现 `candidate-kernel-loaded`，内核状态自动进入观察期并在 1500ms 后提升为 `current/stable`；监督者应用槽仍为 `external-0.19.0-e6acdef0`、`current=stable`、无候选。
  2. 再激活故意自检失败的内核候选并结束进程；监督者再次拉起同一应用槽，内核状态回退到上一稳定版本 `k-af3a05de360f`，坏候选标记 `failed`，监督者应用槽不变、运行进程健康。
- 未作为“真实端到端已验证”宣称的内容：完整真实模型驱动下「身份 / 记忆 / 承诺 / 演化目标 / 未完成任务在新版本和回滚后继续」的用户级跑通；真实 LaunchAgent 安装到本机当前应用并由监督者接管整包更新 / 回滚仍按 [supervisor.md](../supervisor.md) 由用户在本机执行。

## 9. 仍存在的限制

- 本机分发仍是 `Zhiliao Local Signing` 本地自签名，不做 Apple 公证；正式公开分发需要 Developer ID、公证和 TeamIdentifier 校验。
- 内核版本槽与桌面完整应用版本槽是两条路径：内核 / 插件自更新只写 `userData/kernel` 与 `extensions`；桌面宿主、UI、原生行为仍通过完整应用更新器 / 监督者。手工 DMG 覆盖 `/Applications` 的流程与监督者版本槽仍需按 [supervisor.md](../supervisor.md) 统一。
- 尚未给内核版本槽建立每槽独立状态副本；内核切换共享 userData，回滚依赖交接、快照和状态格式向前 / 已知字段兼容。正式跨版本状态迁移仍以实际端到端结果为准。
- 外部监督者的 LaunchAgent 仍未自动安装；本轮的打包应用验证使用隔离 userData，不自动改动本机正在使用的监督者状态。
