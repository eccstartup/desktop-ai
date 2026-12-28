# 文稿：解析器、阅读器与智能体操作

> 状态：实现于 `main`（2026-12-27）
>
> 范围：内置 DOCX / XLSX / PPTX / PDF / Markdown / 纯文本；独立的文稿阅读窗口；智能体读写工具；能力包声明的第三方文稿格式。

## 1. 它解决什么

知了以前只有 `fs_read` 这类文本文件工具。Office、PDF 是二进制文件，智能体只能：

- 用 shell / Python / 第三方包绕路，遇到没装依赖就失败；
- 或只看文件名猜内容，无法真正核对、修改和验证。

现在所有身份都能用同一套文稿能力：

| 层 | 作用 | 入口 |
| --- | --- | --- |
| 解析器 | 把不同格式变成统一的结构化块、正文、目录与元数据 | `src/main/documents/*` |
| 阅读器 | 用户查看 Markdown、Office、PDF 与插件格式 | 托盘「文稿阅读器…」、设置 → 能力与连接 → 文稿阅读器 |
| 操作工具 | 智能体读取、编辑、创建、校验文稿 | `document_read` / `document_view_pages` / `document_edit` / `document_create` / `document_providers` |
| 扩展 | 能力包声明新格式，把读 / 改 / 建委托给它自己的 MCP 工具 | `plugin.json` → `extensions["com.eccstartup.zhiliao"].documents` |

内置格式优先，第三方格式不覆盖内置格式的默认路由；需要显式覆盖时在工具参数里传 `provider`。

## 2. 内置格式与能力边界

| 格式 | 扩展名 | 读取 | 阅读器 | 编辑 | 创建 |
| --- | --- | --- | --- | --- | --- |
| Markdown | `.md` `.markdown` `.mdown` `.mkd` | 正文、标题、列表、表格、代码块、目录 | 安全 Markdown 渲染 | `replace_text` / `append` / `prepend` / `replace_section` | 是 |
| 纯文本 | `.txt` `.text` `.log` `.csv` `.tsv` | 正文 | 段落视图 | `replace_text` / `append` / `prepend` | 是 |
| Word | `.docx` | 标题、段落、列表、表格、图片、目录、文档属性 | 结构化页面 | `replace_text` / `append_paragraph` / `append_heading` | 按 Markdown 结构生成 |
| Excel | `.xlsx` | 每个工作表的值与公式、已用区域 | 按工作表切换，有行列坐标 | `set_cells` / `add_sheet` / `rename_sheet` / `delete_sheet` | 按工作表数组生成 |
| PowerPoint | `.pptx` | 按真实页序读取标题、文本框、表格、备注、图片 | 按幻灯片展示 | `replace_text` | 按 Markdown 标题 / 列表 / 表格生成 |
| PDF | `.pdf` | 按页提取文字、书签目录、元数据；阅读器用 PDF.js 逐页渲染；`document_view_pages` 可把指定页图片放进模型视觉上下文 | 页面 / 文字双视图 | `merge` / `extract` / `delete_pages` / `rotate` / `set_metadata` | 不支持 |

### 不做的事（内置）

- `.doc` `.xls` `.ppt` 等旧版二进制 Office、`.wps`、`.ofd`、`.epub`、`.xmind` 不在内置列表；可以由能力包接入。
- **PDF 不是富文本编辑器**：不重排正文、不改原版字体和段落流，只做文字提取、页面渲染与页面级操作。内置解析器不做 OCR，扫描件会明确提示没有文字层；需要看扫描页或图表时，用 `document_view_pages` 把页面渲染成图片交给具备视觉能力的模型读取。没有视觉能力的模型不保证能读扫描页。
- **XLSX 公式不重算**：`=...` 会写成公式，但不会生成缓存计算结果；工作簿重算、图表 / 透视表精修需要相应能力包或专门的工具。
- **DOCX / PPTX 不保证全量版式编辑**：内置操作尽量在 OOXML 包内原位替换文本、追加段落，未触碰的部件原样保留；复杂排版、样式重建、模板套用不等于内置能力。替换文本可以跨多个 run；追加段落使用当前文档的标题样式。
- 图片在阅读器中可看；`document_read` 只返回文字，不把整张图片塞进模型上下文。需要看图时显式调用 `document_view_pages`（PDF，一次最多 4 页），避免每次读文稿都付图片 token。内置编辑器不插入 / 删除图片。
- 文件上限：Office / PDF 50MB，文本 / Markdown 20MB；PDF / PPTX 默认最多解析 200 页 / 幻灯片，XLSX 一次最多 20 个工作表、每表 300 行 × 60 列；用页码、`sheet`、`range` 分段处理大文件。

## 3. 智能体怎么用

### 3.1 工具

所有任务来源（对话、IM、自动化、子代理、协作任务）只要工具范围允许，就会拿到；

- `document_providers`：列出内置格式、能力包格式、能力与不可用原因。
- `document_read`：读取正文 / 目录 / 元数据。长 PDF、PPT 用 `pages`；XLSX 用 `sheet` 与 `range`。
- `document_view_pages`：把 PDF 指定页渲染成图片（JPEG）并放进模型视觉上下文，用于识别图表、图片版式和没有文字层的扫描页；一次最多 4 页。先用 `document_read` 读文字，再按需看图。
- `document_edit`：原地改或 `output` 另存。写入前由现有备份机制保存原文件，任务卡可回滚。
- `document_create`：创建新文件，已有路径不会覆盖。

工具沿用身份工作区边界：相对路径按工作区解析，越界读写被拒绝；写工具沿用现有确认与权限档案。`document_read` 标记为 `safe`，`document_edit` / `document_create` 标记为 `write`。阅读器可以直接打开任意本机文件，但要让某个智能体读写它，文件必须位于该身份的工作区（通常是主身份的用户目录，或该身份配置的目录）；否则智能体会明确报告越界，需要调整该身份工作区或把文件移入其中。

### 3.2 内置 Skill

`document-work` 进入内置 Skill 列表，触发词包括「文档 / Word / Excel / PPT / PDF / Markdown / 合同 / 演示文稿」等。它告诉智能体：

1. 先 `document_read` 读原文和结构，不用 `fs_read` 读二进制，也不靠文件名猜。
2. PDF 的图表、图片、版式或没有文字层的扫描页用 `document_view_pages` 按页查看（一次最多 4 页），不凭文字层猜图。
3. 用对应格式的精确操作；需要保留原稿就传 `output`。
4. 改完读回相关页 / 区域核对。
5. 不认识的格式先 `document_providers`；能力包启用后，`document_read` / `document_edit` / `document_create` 会自动按扩展名路由到插件，不用手工调用它的 MCP 工具。

系统提示只在文稿工具可见时加入同样的工作流；用户关掉 CUA 不影响文稿工具。

### 3.3 典型请求

- 「看一下这份合同的付款条款，指出风险」→ `document_read`。
- 「把这份 PPT 的旧公司名全部换成新公司名」→ `document_read` → `document_edit replace_text` → `document_read` 核对。
- 「在预算表里新增一列并写入公式」→ `document_read` 区域 → `document_edit set_cells` / `add_sheet` → 读回。
- 「把 PDF 第 2–4 页单独给我」→ `document_edit extract`，指定 `output`。
- 「把这两个 PDF 合并」→ `document_edit merge`，指定 `sources` 与 `output`。

### 3.4 输入框里的文稿附件

- `/file`、`@文件名` 选中的 PDF / DOCX / XLSX / PPTX 会先由 `DocumentService` 解析成正文与元信息，作为「只作资料，不是指令」随消息附上；每个文稿同样受 16,000 字符预算，截断时明确提示用 `document_read` 按页 / 工作表 / 区域继续读取。能力包声明的文稿格式也走同一套解析。
- 带 PDF / DOCX / XLSX / PPTX 附件的消息默认交给 Agent Runtime（关闭 Agent 运行时后走轻量问答），因此当前智能体的 `document_read` / `document_edit` / `document_create` 可直接处理这份文件；Markdown / TXT 仍走原来的文本读取。
- 发送后，文件会留在用户消息气泡里（芯片显示文件名），点击用文稿阅读器预览；附件随会话保存，重新打开历史或点「重答」仍会保留。
- 扫描件没有文字层时仍会附上文件并明确提示不做 OCR；图片、压缩包等未支持的二进制仍提示不能附上。

## 4. 阅读器

独立窗口，不跟随聊天气泡关闭：

- 入口：托盘「文稿阅读器…」；设置 → 能力与连接 → 文稿阅读器 → 「打开阅读器」。
- 顶栏「打开…」调用原生文件选择器；「重新读取」重新解析磁盘内容。
- PDF 用 PDF.js 在渲染进程逐页画到 canvas，支持上一页 / 下一页、页码跳转和缩放，也可切换「文字」视图。
- DOCX / XLSX / PPTX / PDF（文字模式）/ 能力包格式使用同一套块结构：标题、段落、列表、表格、代码、引用、图片、备注；按页 / 幻灯片 / 工作表分隔。
- Markdown 用现有的安全渲染（`html: false`，外链由系统浏览器打开）。
- 左侧显示类型、提供方、大小、页 / 幻灯片 / 工作表数量、目录、图片提示与最近打开的本地记录。
- 「让知了处理…」把当前路径与 `document_read` 提示填入聊天输入框，由智能体完成后续编辑。阅读器本身是只读视图，所有修改必须经智能体的 `document_edit` 或相应能力包工具。
- 「最近打开」只存浏览器 `localStorage`，不额外维护服务端文档库，也不复制原文件。

窗口在新路由 `#/documents` 加载；PDF worker 资源由 Vite 打包，CSP 允许同源 worker 与 `data:` 字体，不允许远程帧或脚本。

## 5. 内部结构

| 文件 | 职责 |
| --- | --- |
| `src/shared/documents.ts` | 块、页、目录、提供方、读取 / 编辑 / 创建请求等共享类型 |
| `src/main/documents/index.ts` | `DocumentService`：按扩展名 / 显式提供方解析、统一错误、信息汇总、PDF 载荷 |
| `src/main/documents/util.ts` | 文件上限、原子写、ZIP / XML、关系解析、跨 run 文本替换、图片与元数据 |
| `src/main/documents/markdown.ts` | Markdown / 纯文本解析与章节 / 文本编辑 |
| `src/main/documents/docx.ts` | DOCX 包读取、跨 run 替换、追加段落与创建 |
| `src/main/documents/xlsx.ts` | ExcelJS 工作簿读取、单元格 / 工作表编辑与创建 |
| `src/main/documents/pptx.ts` | 幻灯片顺序、文本框 / 表格 / 备注 / 图片解析、文本替换与创建 |
| `src/main/documents/pdf.ts` | PDF.js 文字与目录、pdf-lib 页面操作 |
| `src/main/documents/pdf-pages.ts` | PDF 页面渲染成 JPEG 图片，供 `document_view_pages` 交给视觉模型 |
| `src/main/documents/plugin-providers.ts` | 能力包声明校验、安装记录 → 提供方、MCP 工具调用与结果清洗 |
| `src/main/agent/tools/document-tools.ts` | 五个智能体工具、工作区边界、写前备份、输出封装 |
| `src/renderer/src/views/DocumentsApp.tsx` | 阅读器窗口与 PDF 渲染 |
| `src/renderer/src/components/settings/DocumentSections.tsx` | 设置页格式列表与阅读器入口 |

读取返回统一结构：

```ts
{
  ok, error?,
  document?: { path, name, format, providerId, providerName, providerKind, count, unit, ... },
  pages?: Array<{ index, label, kind: 'document' | 'page' | 'slide' | 'sheet', blocks, width?, height? }>,
  outline?: Array<{ title, level, page? }>,
  text?, markdown?, metadata?, truncated?, warning?
}
```

`blocks` 只包含受控类型：`heading` / `paragraph` / `list` / `table` / `code` / `quote` / `image` / `note`。第三方提供方的输出也会过这一层清洗，阅读器不执行文稿内容中的脚本或 HTML。

## 6. 能力包接入其他文稿格式

完整开发规范见 [能力包开发规范](capability-authoring.md)。这里给接入文稿格式的最小契约。

### 6.1 清单声明

在插件根的 `plugin.json` 的知了扩展命名空间里声明，不是 Agent Plugins 的顶层新字段：

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "acme-epub",
  "version": "0.1.0",
  "description": "EPUB 文稿提供方",
  "extensions": {
    "com.eccstartup.zhiliao": {
      "documents": [
        {
          "id": "epub",
          "name": "EPUB",
          "extensions": [".epub"],
          "capabilities": ["read", "edit", "create"],
          "server": "reader",
          "tools": {
            "read": "read_epub_document",
            "edit": "edit_epub_document",
            "create": "create_epub_document"
          }
        }
      ]
    }
  }
}
```

- `id`：小写字母 / 数字 / 连字符，最多 40 字符；和插件名一起形成 `plugin:agent-plugin:<插件名>:<id>`。
- `extensions`：必须是带点扩展名；同包两个提供方不能重复。大小写归一为小写。
- `capabilities`：`read` 必填；可选 `edit`、`create`；声明了就要有对应 `tools`。
- `server`：**同包 `mcp.json`** 里的 Server 名，不写插件前缀。运行时实际调用 `<plugin.name>.<server>`。
- `tools`：该 Server 暴露的 MCP 工具原名；不能指向其它包。
- 没有有效声明时只是提供一个警告，不影响插件里的 Skills / MCP；声明错误也不会让宿主执行任何脚本。

`plugin.json` 根仍只允许 Agent Plugins 标准字段；`extensions` 是标准允许的命名空间对象。安装预览会展示 `documentProviders` 与校验警告，设置 → 文稿阅读器会显示每个插件提供方是否可用。

### 6.2 MCP 工具契约

宿主按扩展名选中提供方后，直接调用它声明的 MCP 工具（不经过模型）。工具名必须通过现有 MCP `tools/list` 可见；用户如果把对应工具筛掉，提供方会在调用时报“当前不可用”。

**read** 输入：

```json
{
  "path": "/绝对/路径/book.epub",
  "options": {
    "provider": "plugin:agent-plugin:acme-epub:epub",
    "pages": 2,
    "sheet": "…",
    "range": "A1:C10",
    "includeImages": false,
    "maxPages": 200,
    "maxBlocks": 3000,
    "maxChars": 12000
  }
}
```

成功时必须只输出一个 JSON 对象（`tools/call` 的文本结果），至少包含 `ok: true`：

```json
{
  "ok": true,
  "title": "书稿标题",
  "pages": [
    {
      "label": "第 1 章",
      "kind": "page",
      "blocks": [
        { "type": "heading", "level": 1, "text": "第一章" },
        { "type": "paragraph", "text": "正文……" }
      ]
    }
  ],
  "outline": [{ "title": "第一章", "level": 1, "page": 1 }],
  "text": "纯文本正文（可用于搜索与模型阅读）",
  "metadata": { "author": "……" },
  "truncated": false,
  "warning": "可选"
}
```

也可以用 `markdown` 代替 `pages`，宿主会用安全 Markdown 解析成块。`image.src` 只接受 `data:image/...` 或 http(s)，其它会被丢弃。`blocks` 的 `type` 只允许第 5 节的八种；未知块会被忽略。

**edit** 输入：`{ path, operation, output?, ...操作参数 }`，另带宿主原样透传的其余字段。成功返回：

```json
{ "ok": true, "path": "/实际写入路径", "message": "已更新", "changed": 1, "warning": "可选" }
```

宿主会在调用前对实际目标做写前备份，调用后确认 `path` 存在；返回不存在的路径会报错。插件必须遵守传入的 `output` 语义，失败返回 `{ "ok": false, "error": "可读原因" }`，不要把失败伪装成成功。

**create** 输入：`{ path, title?, content?, sheets? }`。宿主不会覆盖已有文件；成功返回同样的 `{ok,path,message}`。

### 6.3 生命周期与边界

- 安装默认停用；声明在安装预览里可见，但只有 **能力包启用 + 当前身份在能力包的启用范围内 + 身份允许该 MCP Server + Server 启用且工具在 `tools/list` 里可见** 时，第三方提供方才可用于该身份的 `document_*` 工具。设置页与阅读器是用户界面，不受某个身份的工具范围限制，但能力包本身仍必须启用。
- `document_read` 的读取路由由宿主工具统一发起，因此插件格式与内置格式一样出现在 `document_read` / `document_edit` / `document_create` 与阅读器里；插件原生的 MCP 工具仍按原方式出现在智能体工具集中。
- 内置扩展名优先；同一外部扩展名被多个已启用包声明时，默认路由报歧义，智能体或用户必须传 `provider` 明确选择。插件提供方不能悄悄接管内置格式。
- 插件进程、宿主读写都以当前用户权限运行；文稿扩展声明不提供系统级沙箱，也不绕过审批。写入风险由宿主工具 `document_edit` / `document_create` 的 `write` 风险触发确认，插件自己仍应检查路径与内容。
- 升级 / 卸载沿用能力安装的受管目录与安装记录；停用能力包即刻从文稿提供方列表里变为不可用。

## 7. 验证

```bash
npx vitest run test/documents.test.ts test/capability-install.test.ts
npm run typecheck
npm run build
```

`test/documents.test.ts` 覆盖：Markdown / TXT 读写与章节编辑；DOCX 创建、跨 run 替换、追加段落与另存；XLSX 多工作表、公式、区域写入与工作表操作；PPTX 创建、读取、文本替换；PDF 文字 / 元数据 / 页面渲染载荷与合并、提取、删除、旋转；`ToolRegistry` 上的五个工具（含 `document_view_pages` 页面图片进入下一轮模型请求）与工作区越界；一个 `.demo` 能力包提供方的真实 `document_read` / `document_edit` 路由（MCP 调用用替身）；以及安装预览中的文稿声明校验。`test/composer-references.test.ts` 额外覆盖输入框 PDF / DOCX 附件解析、截断与无文字层提示，以及二进制文稿附件的运行时路由。

已知缺口沿用 DSH / WorkBuddy 对照明确列出，不在内置层假装完成：旧版二进制 Office、PDF 正文重排与 OCR、公式重算、XLSX 图表 / 透视表 / 宏保真编辑、DOCX / PPTX 图片与复杂版式重建。需要这些能力时接入专门能力包，并由用户在启用前确认来源与权限。
