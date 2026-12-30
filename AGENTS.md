# 项目边界

- 本项目是**知了**（`zhiliao`），一个常驻 macOS 的桌面 AI 助手；不是 DeepSeek Harness（DSH）。
- 讨论、设计和实现本项目的功能、插件或扩展能力时，以本仓库的架构、扩展点和约定为准，不要套用 DSH 的插件、bundle、Cordis、preset 等概念。
- 用户说“插件能力”时，默认指知了自身的扩展能力（例如 Skills、MCP、能力包或本仓库明确设计的插件机制）。
- 要开发、修改或验收 Agent Plugins / Agent Skills，先读 [能力包开发规范](docs/capability-authoring.md)，并以其中列出的本地校验器为准。

## 本地启动 Electron 应用（重要）

- DSH（DeepSeek Harness）等 Electron 宿主启动的终端里可能预设 `ELECTRON_RUN_AS_NODE=1`。从这种终端用 `open` 或直接执行二进制启动知了（或任何 Electron 应用）时，Electron 会退化成 Node 模式；没有脚本参数时立即以退出码 0 结束且不打印错误，看起来像“应用打不开”，很容易误判成安装包或代码问题。
- 在这个环境里启动已安装应用请用 `npm run open:installed`（脚本内部执行 `env -u ELECTRON_RUN_AS_NODE open <app>`）；本地开发用 `env -u ELECTRON_RUN_AS_NODE npm run dev`。其它从终端拉起 Electron 的命令（例如 `electron ...`）同样要先 `env -u ELECTRON_RUN_AS_NODE`。
- 该问题只影响从带此环境变量的终端启动；从访达双击启动不受影响。排查启动失败时先确认 `echo "${ELECTRON_RUN_AS_NODE:-<unset>}"`，不要先怀疑应用代码。
