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
  },
  {
    name: 'research-decision-memo',
    description: '用于调研、比较方案并形成带来源的决策备忘；不适用于单纯事实问答或已给出唯一答案的执行。',
    version: 1,
    triggers: ['调研', '决策备忘', '比较方案', '方案比较', '选型', '市场调研', '竞品'],
    tools: ['web_search', 'web_fetch', 'fs_read', 'fs_write', 'update_plan', 'record_decision', 'finish'],
    risk: 'network',
    body: `# 何时用
需要比较多个方案、阅读资料并给出有依据的建议时；交付通常是带来源的 Markdown 决策备忘。

# 何时不用
只问一个确定事实、只需要翻译/解释一段文字，或用户已经指定唯一方案只要执行时，不要套这份流程。

# 输出形态
一份可打开的备忘录：问题与决策背景、比较维度、来源质量、关键结论及引用、反例与不确定性、建议、未决项。结论要能对应到实际读过的资料，不把未读内容写成来源。

# 步骤
1. 先明确读者、要决定什么、时间/预算/硬约束，以及什么不在范围内。信息足够就先开始；只有会改变方案的阻塞问题才 ask_user。
2. 用 update_plan 拆成可验收的步骤，每步写 outputs、doneWhen；用 update_task_brief 记录交付路径、必需验收和假设。
3. 优先用 web_search / web_fetch、资料库和本地文件读取；桌面操作只在必须查看网页真实交互时使用。记录实际读过的来源和日期。
4. 记录关键取舍和被否方案（record_decision），避免压缩或恢复后重新走已否决路线。
5. 输出到任务契约里的路径，写清事实、推断和未见；引用工具实际返回的来源，不编造 [n] 或资料引用。
6. 完成后读回文件，运行契约验收；研究结论属高风险主观交付，按任务契约做独立复核，按复核意见修改或如实保留分歧。

# 质量门槛
- 每个关键结论至少有来源或明确标为推断；来源质量、日期与适用范围可见。
- 至少写一个反例/反对意见以及为什么没有采纳它。
- 未解决项、未知和假设不隐藏；没有查到就说查不到及还缺什么。
- 文件路径真实存在且非空；不能只给聊天里的一段“已完成”。

# 失败后的换法
来源打不开就换公开来源或资料库，并说明覆盖不足；不要凭记忆补数字。搜索范围太宽就缩小问题或因变量。上下文压缩前把决定、理由和已否方案写进任务事件。`
  },
  {
    name: 'code-change',
    description: '用于修复缺陷、实现代码功能或补测试；不适用于纯代码讲解或不打算改仓库的问答。',
    version: 1,
    triggers: ['修复bug', '修 bug', '改代码', '修改代码', '实现功能', '加功能', '补测试', '重构代码', '回归测试'],
    tools: ['fs_read', 'fs_search', 'fs_write', 'shell', 'update_plan', 'update_task_brief', 'record_decision', 'record_attempt', 'finish'],
    risk: 'exec',
    body: `# 何时用
用户要改一处代码、修 bug、实现功能或补测试，且最终要有代码改动或通过/失败的测试证据。

# 何时不用
用户只问某段代码是什么意思、只做代码审查不改仓库，或是概念问答；这种情况直接回答/给出审查，不强行建改动契约。

# 输出形态
最小必要的代码/测试改动、实际运行过的命令与退出码、改动文件清单、未验证项。没有运行验证时不能写成“测试通过”。

# 步骤
1. 用宿主预检事实确认仓库类型、可用测试/构建命令及来源；预检没查到就读取项目文档或询问，不猜命令。
2. 先读相关代码与现有测试，复现失败或记录失败证据；不要只看 issue 描述就改。
3. 用 update_task_brief 写明改动范围、要改的文件、必需测试和 doneWhen；写入范围要符合用户确认的 taskGrant。
4. 做最小改动，保持既有风格。先跑相关测试，再跑必要构建；把测试输出、退出码和证据 callId 记进计划步骤。
5. 记录关键取舍和已试失败路线；不要反复试已否决方案。
6. 用 finish 报告改了什么、测试结果、未运行项和风险。代码类任务优先用测试判断，不靠模型口评。

# 质量门槛
- 命令必须真实执行且退出码被读取；失败要说清哪项失败。
- 不超出授权目录，不删无关文件，不提交密钥；外部发送/推送仍需单独授权。
- 测试通过只对实际跑过的范围成立，未跑的测试列为未验证。

# 失败后的换法
测试命令不存在：改用项目实际配置或明确未知，不用伪造输出。测试因网络/环境失败：归因为环境并保留日志。改动范围膨胀：缩小到最小修复并说明额外发现。`
  },
  {
    name: 'data-analysis',
    description: '用于 CSV/Excel、指标、口径和图表的分析交付；不适用于没有数据文件的概念解释或凭印象猜测数字。',
    version: 1,
    triggers: ['CSV分析', 'Excel分析', '数据分析', '数据口径', '指标分析', '图表', '透视表', '数据清洗'],
    tools: ['fs_read', 'document_read', 'fs_write', 'shell', 'update_plan', 'update_task_brief', 'record_decision', 'finish'],
    risk: 'exec',
    body: `# 何时用
需要读取表格/数据文件、核对口径、计算指标并交付可复核结果或图表时。

# 何时不用
只是在解释一个指标名称、给通用 SQL 示例、或用户没有提供数据且不需要实际计算时，不标成“已分析数据”。

# 输出形态
写明数据来源和口径的结论、可重复的分析脚本或命令、原始输出/汇总产物、总数/空值/异常核对、假设。必须能由别人重跑。

# 步骤
1. 先用 document_read 看工作表/列名/前几行，或读取 CSV 表头和行数；宿主预检事实可作起点，但以当前文件为准。
2. 用 update_task_brief 记录数据路径、输出路径、指标口径和验收；把口径、单位、缺失值处理写成 assumptions。
3. 写可重复脚本/命令，不手工编造计算结果；所有合计、空值、重复、异常和边界都要核对。
4. 将脚本、原始结果和结论保存到契约路径；图表要能追溯到数据列和过滤条件。
5. 读回交付物，核对结构性验收（行列、合计、JSON、文件哈希/大小）；运行命令验收并记录退出码。
6. 用 finish 报告实测结果、脚本位置、未验证假设。口径不清会影响结论时，先 ask_user。

# 质量门槛
- 不把公式缓存值当成已计算；不把缺失值悄悄当 0。
- 口径变化必须写进契约新版本和决定记录，旧结论不能冒充新口径。
- 数字能从原始输出重算，合计和明细对得上；异常要列出而不是隐藏。

# 失败后的换法
结构读不出：先确认格式/编码/工作表，必要时用只读脚本检查；不要猜列名。命令失败：保留 stderr 和退出码，缩小数据范围复现。口径冲突：停下来问用户选择哪个，不自行选。`
  },
  {
    name: 'document-delivery',
    description: '用于报告、Word、PPT、纪要等文稿交付；不适用于只解释格式或只需一两句话的问答。',
    version: 1,
    triggers: ['写报告', '写文档', '制作PPT', '做PPT', '演示文稿', '会议纪要', '写方案', 'Word文档', '交付文稿'],
    tools: ['document_read', 'document_create', 'document_edit', 'fs_read', 'fs_write', 'update_plan', 'update_task_brief', 'finish'],
    risk: 'write',
    body: `# 何时用
需要交付一份可打开的文稿（Markdown/TXT/DOCX/XLSX/PPTX/PDF 等），并要按读者和用途核对内容、结构时。

# 何时不用
用户只问“DOCX 怎么打开”或只要一段短文本回复，不需要生成/修改文件时，直接回答，不要为了用工具而生造文件。

# 输出形态
说明读者和形态、提纲、草稿、按原要求复核后的最终文件及其真实路径；有原稿时保留原稿并报告输出路径。

# 步骤
1. 确认读者、用途、篇幅/页数/格式和必须覆盖的要点；阻塞信息才问用户。
2. 用 update_task_brief 写交付物路径、格式、必需验收（页数/行列/必需章节等）和假设。
3. 先用 document_read 读已有原稿和结构（DOCX/XLSX/PPTX/PDF 不要用 fs_read 当文本读）；列提纲。
4. 用 document_create / document_edit 或文本工具制作；不要覆盖已有文件，除非用户明确允许或按契约指定。
5. 完成后读回最终文件核对结构、必需内容和路径；做结构验收及文件哈希/大小检查。
6. 用 finish 给出原稿/输出路径、检查了什么、还有什么没验证。无法可靠判断版式/图片时明确说未验证。

# 质量门槛
- 最终文件真实存在、非空、能在阅读器中打开；必需章节/表格行列/页数由宿主回读验证。
- 不把 Markdown 创建成功说成 Word/PPT 的版式已经完美；格式支持边界要说明。
- 交付前对照契约逐条核对；缺少必需项不能 finish 成已验证完成。

# 失败后的换法
格式不支持：说明内置能力边界或用能力包/其他工具，不声称已生成。结构回读失败：先检查文件是否损坏或工具是否截断。版式要求无法机检：标为未验证并请用户确认。`
  }
]
