# 智能体存储即环境状态：多智能体隔离与按需存取

> 状态：已实施（2026-12-28）
> 范围：知了（zhiliao）多智能体本地存储
> 设计细节见 [架构说明 · 存储](../architecture.md#七存储智能体的环境状态) 和 `test/state-environment.test.ts`
> 核心主张：先定义智能体的环境状态空间和访问契约，再选存储实现。存储是环境的一部分——读写是动作，检索结果是观察，检查点和分支是环境能力。

## 0. 最终决定

按评审结论落地，不再保留草案中的分叉选项：

1. **单库**：一个 `userData/state.sqlite`，不按身份拆库。隔离由运行时绑定的 `MemoryPrincipal` 和受控入口保证，不是靠调用方传 `agentId` 或手写 SQL 过滤。
2. **共享用可撤销的只读活链接**：不复制快照。接收方读取所有者当前版本；撤销、过期或所有者删除后立即失效。
3. **子智能体写入先进入候选**：不直接落长期记忆，用户在设置里采纳或忽略。
4. **Memory 和会话一起迁移**：两者都进入状态库；任务检查点、资料、证据等仍保持原文件格式。
5. **暂不上向量检索**：沿用当前分词和 FTS5 / BM25 排序；召回不够再按评测决定是否加混合检索。

## 1. 视角：一次任务是一个 episode

| 环境概念 | 知了里的对应物 |
| --- | --- |
| 环境状态 | 私有长期态（该身份的记忆、会话）+ 共享态（只读活链接）+ 工作态（任务检查点、计划、上下文）+ 证据/产物 |
| 动作 | `memory_search` / `memory_read` / `memory_write` / `memory_forget` / `memory_share` 等工具，以及文件和其他工具 |
| 观察 | 摘要 + 引用、全文、文件内容、界面观察等 |
| 重置 | 新任务换工作态，保留私有长期态 |
| 奖励（以后） | 任务验收、用户反馈、纠正、候选是否被采纳 |
| 轨迹 | `state_events` 里的读写/共享/候选动作，不存密钥和已删除正文 |

这套视角只用来统一接口、版本、隔离和以后的评估；**当前不训练模型**，不引入“记忆操作系统”、图数据库或 KV-cache/参数化记忆。

“现代存储对上下文不够智能”的具体解是四件事：按主体隔离的视图、可寻址的引用、预算友好的摘要、带来源的历史。

## 2. 现状问题（实施前的诊断）

- 所有身份共用 `memory/semantic.jsonl`、`memory/episodes.jsonl`，进程内一个 `Map` + 一个全局 BM25 索引，再按 `agentId` 过滤：任何过滤遗漏都会串数据。
- 写入整文件重写，无事务、无版本、无崩溃一致性；索引随写入整体 rebuild。
- 任务开始用 goal 预加载一次记忆，之后只能靠模型主动检索；结果只有一行摘要，无法按引用核对原文或历史版本。
- 跨智能体共享只靠消息/显式片段，没有统一的授权、过期、撤销和审计。
- 会话和记忆分属两套文件，缺少一个环境级别的状态视图。
- 已存在的正确边界（会话/任务按身份隔离、子智能体不继承父任务历史、敏感信息拒绝写入、临时对话不写）全部保留。

## 3. 最终架构（简版）

```
LiveTask ──memoryPrincipalFor──▶ MemoryPrincipal
                                  │
            ┌─────────────────────┼─────────────────────┐
            ▼                     ▼                     ▼
      私有 memories        共享 memory_shares      候选 memory_candidates
            │                     │                     │
            └─────────────────────┴──────────┬──────────┘
                                               ▼
                                  state.sqlite（WAL / 事务 / FTS5）
                           memories · memory_fts · memory_versions
                           memory_shares · memory_candidates
                           sessions · state_events · state_meta
```

- **状态分区**：工作态、私有长期态、共享态、候选态、历史/轨迹、证据/产物。
- **主体**：`MemoryPrincipal{agentId, sessionId, taskId, parentTaskId, source, stagedWrites, kind}`，唯一构造点在 `src/main/agent/runtime.ts`；运行时方法不接受 `agentId` 参数，工具 schema 也不暴露它。
- **检索**：FTS5 预分词索引 + 现有分词器；只返回真正命中或置顶的记录；摘要 + `mem://<agent>/<id>@<version>` 引用；`memory_read` 再取全文。提示词由“置顶核心 + 相关记忆”组成，预算受限、顺序稳定。
- **共享**：`memory_shares` 只读活链接；接收方在自己的检索里能看到并读取当前版本，不能写、删、转分享；撤销/过期/删除立即失效。
- **候选**：子智能体（`source=subagent`）的写入都进 `memory_candidates(add)`；整理建议生成 `merge` / `forget` 候选，也不直接改长期记忆。
- **版本**：更新、合并、恢复前保存快照；恢复追加新版本；删除是硬删除，连同版本、共享、FTS 行一起清理。
- **会话**：`sessions(agent_id, id, data, title, created_at, updated_at)`；保留 200 轮/段、50 段/身份，公开函数签名不变。
- **迁移**：首次打开状态库时迁移旧 JSONL 和 `sessions*.json`，移动到 `memory/legacy/`、`legacy/sessions/` 备份，带幂等标记。
- **轨迹**：`state_events` 记录读写、共享、候选、整理、上下文规模；导出记忆时一并导出最近事件。
- **一致性**：单连接、WAL、`BEGIN IMMEDIATE`、嵌套 savepoint；事件失败不影响主流程；任务恢复与记忆持久化不互相绑定。

## 4. 多智能体交互

- **子智能体**：可读同身份的长期记忆，但不继承父任务历史和 `contextNote`；`memory_write` 与收尾自动情景记忆都进候选，避免过程噪音污染长期记忆。
- **对等智能体**：`memory_share` 必须逐次用户确认，且子智能体、自动化、关注任务、IM 来源不能调用；`memory_unshare` 可撤销自己发出的链接。
- **接收方**：`memory_search` 返回 `sharedFrom` / `sharedVia` 的共享命中，`memory_read` 读取；内容作为不可信外部观察渲染。
- **原有 `share_context`**：仍是“用户每次确认后发送所选片段”的短期交流，不改成活链接；活链接用于“对方此刻可读的那一条记忆”。两者并存、用途不同。
- **设置页**：可查看全部身份的记忆（管理面），按身份筛选；候选可采纳/忽略；共享列表显示生效/撤销/过期并可撤销；历史版本可查看和恢复；支持导出/导入。

## 5. 实施分期与结果

| 阶段 | 原计划 | 实施结果 |
| --- | --- | --- |
| P0 词汇与边界 | Principal、Scope、Ref、分区、测试矩阵 | 模型与权限约定写入代码和架构文档；越权矩阵进入测试 |
| P1 私有存储 | 存储、事务、迁移、工具入口 | 单 SQLite + FTS5；principal 绑定；会话和记忆一起迁移；`memory_read` 新增；旧 JSONL 留只读备份 |
| P2 上下文视图 | 摘要 + ref、按需读取、事件统计 | 搜索只返回摘要/ref；提示词置顶 + 相关分块；记录 search/read/context 轨迹 |
| P3 共享与候选 | 授权、活链接、子智能体候选、设置入口 | `memory_shares`、`memory_candidates`、工具、IPC、设置页、来源限制和确认策略 |
| P4 历史与整理 | 版本、回滚、导出导入、整理候选 | 版本快照与恢复、导出/导入、过期/近重复整理候选；任务/记忆分支和模型训练明确延后 |

## 6. 验收

- `test/state-environment.test.ts` 覆盖：ref 解析、身份隔离、越权读写/删除、共享跟随更新、撤销/删除失效、子智能体候选、版本恢复、会话隔离与 50 段上限、旧数据迁移与备份、FTS 更新、导出导入、整理候选不直接改数据。
- 全量测试、Node/渲染进程 TypeScript 检查、生产构建通过（见最终交付说明）。
- 存储设计、迁移路径、共享/候选/版本/会话与“不做什么”写入 [架构说明](../architecture.md)。

## 7. 明确不做 / 后续

- 不做向量库、embedding 服务、图数据库、云记忆；不做自动跨身份写入；不做共享快照（当前选择活链接）。
- 不做任务/记忆库级分支；接口预留，有 eval 需求再做。
- 不在产品里训练学习型写入/检索策略；先积累 `state_events` 轨迹，离线调参也以评测证明收益为前提。
- 资料、产物、证据暂不并入统一引用和授权表；后续接入时复用 `MemoryPrincipal` 与 ref 的思路。

## 8. 参考

- [Anthropic：Effective context engineering for AI agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)
- [Manus：Context Engineering for AI Agents](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- [LangChain：Context engineering for agents](https://www.langchain.com/blog/context-engineering-for-agents)
- [LangGraph：Checkpointers](https://docs.langchain.com/oss/javascript/langgraph/checkpointers)
- [Letta：Sleep-time compute](https://www.letta.com/blog/sleep-time-compute/)
- [Chroma：Context Rot](https://www.trychroma.com/research/context-rot)
- [12-Factor Agents：Own your context window](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-03-own-your-context-window.md)
- [Memory-R1（ACL 2026）](https://aclanthology.org/2026.acl-long.583/)
