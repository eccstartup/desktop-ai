# 知了 0.15.5 · macOS

## 文稿：能读、能改、也能看图

- 新增统一**文稿层**：内置 Markdown / TXT / DOCX / XLSX / PPTX / PDF 解析器，输出统一块结构、目录、正文与元数据。Word 支持标题、列表、表格、图片和段落内加粗 / 斜体；Excel 按工作表暴露单元格、行列坐标、值与公式；PowerPoint 按真实页序读取文字、表格、备注与图片；PDF 提取文字、书签与元数据。
- 新增独立**文稿阅读器**窗口（托盘「文稿阅读器…」或 设置 → 能力与连接 → 文稿阅读器）：PDF 用 PDF.js 逐页渲染，也可切到文字视图；Markdown 安全渲染；Office 用结构化块展示；左侧有目录与最近打开。「让知了处理…」会把当前文件路径填进对话。
- 新增五个智能体工具：`document_read`（正文 / 目录 / 元数据，PDF、PPTX 分页，XLSX 指定工作表与区域）、`document_view_pages`（把 PDF 页面渲染成图片放进视觉上下文，识别图表、图片版式与扫描页，一次最多 4 页）、`document_edit`（精确替换、追加段落、写入单元格、PDF 页面操作与另存）、`document_create`（Word / Excel / PowerPoint / Markdown / TXT）与 `document_providers`。内置 Skill `document-work` 与系统提示要求先读后改、改后回读核对；写操作沿用工作区边界与写前备份。
- 新增能力包**文稿提供方**契约：能力包可在 `plugin.json` 的知了扩展命名空间里声明扩展名、能力与同包 MCP 工具；安装预览展示声明与校验警告，启用后再按扩展名自动路由。内置格式优先，第三方格式由 `provider` 明确选择；详见 `docs/documents.md` 与 `docs/capability-authoring.md`。
- **输入框附件可以直接读文档**：`/file` 或 `@` 选中的 PDF / DOCX / XLSX / PPTX 不再被当成「二进制文件」拒绝，会先提取正文、页数 / 工作表信息与截断提示；带这类附件的消息交给 Agent Runtime，可用 `document_read` 按页继续读，也可让智能体编辑。
- **发出的文件留在聊天里**：用户消息气泡显示文件芯片，点击用文稿阅读器预览；附件随会话历史保存，「重答」也会保留。添加文件 / 文件夹后不再弹「已添加」提示，芯片本身就是反馈。
- **剪贴板图片可粘贴**：在输入框按 `⌘V` 粘贴图片，会挂成缩略图；发送后显示在用户气泡里并可放大预览。普通识图问答走轻量视觉链路；自动模式或需要工具 / 动手执行时，图片会随任务交给 Agent Runtime。
- PDF 里的图表、图片和扫描页不会自动整本塞进上下文，智能体可按需用 `document_view_pages` 查看；内置解析器不做 OCR，扫描页需要模型具备视觉输入能力。旧版 `.doc` / `.xls` / `.ppt`、PDF 正文重排与复杂版式编辑仍不在内置范围。

## 验证

- `npm test`（111 个文件 / 547 个测试）、`npm run typecheck`、`npm run build` 通过。
- 本机 macOS arm64 打包与本地安装验证通过；用一份 10 页 PDF 实测了正文提取、页面图片渲染与图片进入模型上下文。
- 说明见 `docs/documents.md` 与 `docs/chat-commands.md`。

## 下载

适用于 macOS 14 及以上的 Apple Silicon Mac（arm64）。DMG 使用本地自签名，未经 Apple 公证。
