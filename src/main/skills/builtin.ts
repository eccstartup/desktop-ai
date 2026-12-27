export interface BuiltinSkill {
  name: string
  description: string
  version: number
  triggers: string[]
  tools: string[]
  risk: 'safe' | 'ui' | 'write' | 'exec' | 'network'
  body: string
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  {
    name: 'browser-search',
    description: '在浏览器中搜索关键词并读取结果摘要',
    version: 1,
    triggers: ['搜索', 'Safari', '浏览器'],
    tools: ['observe', 'press', 'set_value', 'key', 'type', 'web_search'],
    risk: 'ui',
    body: `# 何时用
用户要求用浏览器搜索或查看网页内容时。

# 步骤
1. 先 observe 确认浏览器在前台；不在就用 activate 切到 Safari。
2. 聚焦地址栏（key: cmd+l），输入查询词，回车。
3. 等页面稳定后再 observe，把前三条结果读给用户。

# 注意
- 不要替用户点登录、付款、提交类按钮。
- 搜索失败先确认网络与前台应用。
- 如果只是想查资料，优先用 web_search，不必操作浏览器。`
  },
  {
    name: 'form-fill',
    description: '读取表单、填写字段，提交前停下确认',
    version: 1,
    triggers: ['表单', '填写', '注册'],
    tools: ['observe', 'set_value', 'press'],
    risk: 'ui',
    body: `# 何时用
用户要求填写网页或应用里的表单时。

# 步骤
1. observe 读取表单字段和当前值。
2. 按字段逐项 set_value；必填但用户没给的字段用 ask_user 询问。
3. 填写后重新 observe 核对。
4. 提交、支付、发送类按钮必须先停下来确认，绝不自动点击。

# 注意
- 密码、验证码、银行卡号不要写入记忆。
- 拿不准的字段不要乱填。`
  },
  {
    name: 'git-commit',
    description: '查看改动、暂存、写提交信息并提交（不自动 push）',
    version: 1,
    triggers: ['提交', 'git', 'commit'],
    tools: ['shell', 'fs_read', 'fs_list'],
    risk: 'exec',
    body: `# 何时用
用户要求把当前仓库改动提交时。

# 步骤
1. shell 运行 git status -sb 和 git diff --stat 查看改动。
2. 根据用户意图选择要暂存的文件（git add <paths>）。
3. 写清楚的中文提交信息，执行 git commit -m "..."。
4. 汇报提交结果。

# 注意
- 永远不要自动 git push --force。
- 不要提交含密钥的文件；发现 .env、secret 等先提醒用户。`
  },
  {
    name: 'mac-settings',
    description: '通过系统设置界面修改某项权限或选项',
    version: 1,
    triggers: ['系统设置', '权限', '辅助功能'],
    tools: ['observe', 'click', 'press', 'key'],
    risk: 'ui',
    body: `# 何时用
用户要求修改 macOS 系统设置里的权限或选项时。

# 步骤
1. activate 系统设置。
2. observe 定位对应的设置面板。
3. 按需要点击/切换开关。
4. 修改后 observe 确认状态，并告诉用户结果。

# 注意
- 不要替用户关闭安全相关开关，除非用户明确要求。
- 找不到面板时可以用设置搜索框。`
  },
  {
    name: 'loop-script',
    description: '写循环 / 后台脚本，并可从运行列表随时停止',
    version: 1,
    triggers: ['循环', '定时', '后台', '脚本', '每隔', '反复', '持续'],
    tools: ['shell', 'start_script', 'list_scripts', 'stop_script'],
    risk: 'exec',
    body: `# 何时用
用户要「每隔几秒 / 几分钟做一次」「持续盯着某个东西」「在后台跑一个脚本」时。

# 步骤
1. 需要同步结果的一次性命令用 shell；需要循环、后台或和用户并行做别的事用 start_script。
2. start_script 传 repeatEveryMs（至少 1000）就是循环脚本；按用户意图再设 maxRuns 或 durationMs。用户没有明确说要长期运行时，优先设一个合理的次数或时长上限。
3. 启动后不要假设成功：用 list_scripts 看 runCount、最近输出和错误；需要停止时用 stop_script（单条）或 all: true（全部）。
4. 用户也能在界面「运行中的脚本」里手动停止；不要建议用户去终端自己找进程。

# 注意
- 不要在 shell 里直接写无限 while 循环然后等它返回；这类脚本要改用 start_script，否则会撞到 120 秒工具超时。
- 循环里不要疯狂轮询；间隔至少 1 秒，网页 / API 更要放慢，避免触发限流。
- 写文件、发消息等副作用循环要格外谨慎；不要在循环里反复点击购买、发送或提交。
- 脚本在任务结束后仍然运行是正常的；确认不再需要时主动停止它。`
  },
  {
    name: 'macos-desktop-terms',
    description: 'macOS 桌面术语对照：菜单栏、状态栏、程序坞、空间、全屏等',
    version: 1,
    triggers: ['术语', '菜单栏', '状态栏', '程序坞', 'Dock', '桌面', '全屏', '调度中心', '台前调度'],
    tools: ['lookup_desktop_term'],
    risk: 'safe',
    body: `# 何时用
用户用口语描述桌面上的某个位置，而你不确定它对应 macOS 的哪个系统部件时。

# 怎么用
1. 先调用 lookup_desktop_term，传入用户原话（例如“右上角状态栏”“下面那一排”“红绿灯”）。
2. 按返回的“统一叫法 / 怎么找 / 容易混淆”对齐后再观察和操作。
3. 如果需要用户确认，直接说明你理解的对应关系，例如「你说的右上角状态栏，我理解是菜单栏右侧的状态区」。

# 容易混淆
- “状态栏”可能指菜单栏右侧，也可能指应用窗口底部；先看位置。
- 程序坞（Dock）不是启动台；“任务栏 / 托盘”是 Windows 说法。
- 绿键默认全屏，按住 Option 再点才是缩放窗口；“最大化”不是 macOS 的正式叫法。
- “桌面”可能指文件区域，也可能指一个空间（Space）。`
  },
  {
    name: 'document-work',
    description: '读取、编辑与创建 Word / Excel / PowerPoint / PDF / Markdown 文稿及能力包支持的格式',
    version: 1,
    triggers: ['文档', 'Word', 'Excel', 'PPT', 'PowerPoint', 'PDF', 'Markdown', '表格文件', '演示文稿', '合同'],
    tools: ['document_read', 'document_view_pages', 'document_edit', 'document_create', 'document_providers'],
    risk: 'write',
    body: `# 何时用
用户要读、改、创建或总结本机文稿时使用：DOCX、XLSX、PPTX、PDF、Markdown、TXT，以及能力包装好的其他格式。

# 先读再改
1. 先用 document_read 读原文、目录或元数据。PDF / PPTX 长文稿用 pages 分页，XLSX 用 sheet / range 精准读取；不要用 fs_read 读二进制 Office / PDF，也不要只看文件名猜内容。
2. PDF 里的图表、图片、版式或没有文字层的扫描页，用 document_view_pages 把页面渲染成图片再看（一次最多 4 页）；不要只凭文字层猜测图片内容，也不要声称做过未实际查看的图片识别。
3. 修改前先确认目标段落、工作表区域、幻灯片或 PDF 页码的真实内容；需要保留原文时用 output 另存，不要默认覆盖。
4. 按其真实格式调用 document_edit：
   - Markdown / TXT：replace_text、append、prepend、replace_section；
   - Word：replace_text、append_paragraph、append_heading；
   - Excel：set_cells、add_sheet、rename_sheet、delete_sheet；
   - PowerPoint：replace_text；
   - PDF：merge、extract、delete_pages、rotate、set_metadata。
5. 修改后读回相关页 / 区域核对，再汇报改了什么。备注系统会在写入前自动备份；失败时不要反复盲试或改用脚本绕开支持范围。

# 创建
- 新文件用 document_create，不覆盖已有文件。
- DOCX / PPTX 用 Markdown 结构（标题、段落、列表、表格）生成；XLSX 用 sheets 数组；公式以 = 开头，不伪造计算结果。
- 创建后可用 document_read 核对，或告诉用户可以在「文稿阅读器」里打开路径查看。

# 其他格式与能力包
- 遇到不认识的扩展名，先调用 document_providers 看有没有能力包装好了对应格式。
- 能力包启用并由用户授权后，document_read / document_edit / document_create 会按扩展名自动路由到它的提供方；有多个提供方时在参数里带 provider。
- 格式由内置支持不代表能无损重排所有版式：PDF 只做页面级操作，Office 编辑保留未触碰部分，复杂排版 / 公式重算 / 扫描件 OCR 需要相应能力包或用户确认。
- 能力包未启用时，明确告诉用户到「设置 → 能力与连接 → 能力包」启用；不要声称插件已经生效。`
  }
]
