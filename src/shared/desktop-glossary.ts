/**
 * macOS 桌面术语表：把用户口语映射到系统里的统一部件。
 *
 * 这份数据同时服务于三处：
 * - Agent 系统提示里的「核心术语对齐」与按任务匹配的相关术语；
 * - lookup_desktop_term 工具（模型拿不准时按需查）；
 * - 测试与文档，避免同一套叫法散落在 prompt 里各自漂移。
 */

export interface DesktopTerm {
  id: string
  /** 统一中文叫法 */
  term: string
  /** Apple 系统 / HIG 里的英文叫法 */
  english: string
  /** 用户可能说过的口语、别名、Windows 类比说法 */
  aliases: string[]
  /** 指的是哪块区域 / 哪个系统对象 */
  what: string
  /** 用户通常想做什么 */
  intents: string[]
  /** 找得到 / 操作时的要点 */
  how: string[]
  /** 最容易混淆的地方 */
  confusions: string[]
}

export const DESKTOP_TERMS: DesktopTerm[] = [
  {
    id: 'menu-bar',
    term: '菜单栏',
    english: 'menu bar',
    aliases: ['顶部菜单', '最上面那条', '顶部菜单栏', '苹果菜单栏', 'menubar', 'menu bar'],
    what: '屏幕最上方横贯整屏的系统级菜单。左边是苹果菜单和当前应用的菜单（文件、编辑、显示…），右边是菜单栏状态区。',
    intents: ['找应用里的菜单命令', '看当前应用有哪些菜单项', '点菜单里的某个选项'],
    how: [
      '菜单栏属于当前前台应用；先确认前台应用，再查它的 AXMenuBar / AXMenuBarItem，按菜单标题逐级打开。',
      '如果用户找的是某个菜单命令，优先按菜单标题定位，不要依赖旧截图里的坐标。'
    ],
    confusions: ['不是窗口标题栏、工具栏，也不是窗口内部的“状态栏”。']
  },
  {
    id: 'menu-bar-extras',
    term: '菜单栏状态区（菜单栏图标）',
    english: 'menu bar extras / status items',
    aliases: [
      '状态栏',
      '右上角状态栏',
      '右上角',
      '右上角小图标',
      '顶部右边',
      '顶栏图标',
      '菜单栏图标',
      '系统托盘',
      '托盘',
      '通知区域',
      'WiFi 图标',
      '电池图标',
      '时钟那里',
      'menu bar extras'
    ],
    what: '菜单栏右侧由系统与第三方应用放置的小图标：Wi‑Fi、电池、输入法、时钟、控制中心、蓝牙、音量等。',
    intents: ['点右上角某个图标', '打开 Wi‑Fi / 电池 / 输入法等快捷入口', '点某个应用放在菜单栏的常驻图标'],
    how: [
      '先用截图确认用户说的是哪一个图标；系统状态项通常在 AX 树里表现为菜单栏项，第三方图标可能只画在菜单栏上、AX 树不稳定，必要时用截图坐标点击并用 observe 复核。',
      '用户想改系统开关时，系统设置和控制中心通常比点状态图标更稳。'
    ],
    confusions: [
      '“状态栏”在 macOS 上不是正式的系统术语：可能指菜单栏右侧（这里），也可能指应用窗口底部（应用状态栏）。先看用户描述的位置。',
      'Windows 的“系统托盘 / 通知区域”不是 macOS 的正式叫法；macOS 使用菜单栏状态区 / 菜单栏图标。'
    ]
  },
  {
    id: 'app-status-bar',
    term: '应用状态栏',
    english: 'app status bar',
    aliases: ['状态栏', '窗口底部状态栏', '底部状态栏', '窗口最下面那条', 'VS Code 状态栏', '蓝条'],
    what: '应用自己的窗口内部的状态栏，通常在窗口底部（如 VS Code、Xcode），用来显示行列号、分支、语言模式等。',
    intents: ['看应用内部的状态', '点窗口底部的某个按钮'],
    how: ['这属于应用窗口内部控件，先看 AX 树里窗口的子树；不要把它当系统菜单栏。'],
    confusions: ['与菜单栏状态区完全不同。用户只说“状态栏”时，先确认位置是“屏幕最上方”还是“窗口里面”。']
  },
  {
    id: 'window-toolbar',
    term: '窗口标题栏 / 工具栏',
    english: 'window title bar / toolbar',
    aliases: ['标题栏', '窗口标题栏', '工具栏', '窗口顶上', '地址栏', '标签栏', 'toolbar'],
    what: '单个应用窗口内部的顶部区域：左上角窗口按钮、窗口标题，以及应用自己的工具栏按钮（浏览器的地址栏 / 标签栏也在这里）。',
    intents: ['点窗口顶部的按钮', '在浏览器里找地址栏', '切换标签页'],
    how: ['从当前前台应用的 AXWindow 子树找；菜单命令在系统菜单栏，不在窗口工具栏。'],
    confusions: ['不是屏幕最上方的菜单栏；也不是屏幕底部的状态栏 / 程序坞。']
  },
  {
    id: 'traffic-lights',
    term: '窗口红黄绿按钮（交通灯）',
    english: 'window controls / traffic lights',
    aliases: ['红黄绿', '红绿灯', '红黄绿三个点', '左上角三个点', '窗口按钮', '关闭按钮', '最小化按钮', '全屏按钮', '绿灯', '黄灯', '红灯'],
    what: '窗口左上角的红（关闭）、黄（最小化）、绿（进入全屏；按住或悬停可看到“缩放 / 移到左 / 右”）三个按钮。',
    intents: ['关闭 / 最小化 / 放大窗口', '进入全屏', '把窗口放到左侧或右侧'],
    how: [
      '先确保目标窗口在前台；点绿键默认进入全屏，按住 Option 再点通常是“缩放”，悬停可展开其他窗口排列。',
      '进入全屏会占用一个独立空间；调度中心 / 台前调度里会单独显示。'
    ],
    confusions: ['“全屏”不等于“最大化 / 缩放”；“关闭窗口”通常不等于退出应用。']
  },
  {
    id: 'dock',
    term: '程序坞',
    english: 'Dock',
    aliases: ['Dock', '程序坞', '底部那一排', '下面那一排', '下面一排图标', '底部栏', '底部图标', '任务栏', '应用程序那一排'],
    what: '屏幕底部（或用户改到左 / 右侧）的一排常用应用、最近使用应用和堆栈；可以自动隐藏。',
    intents: ['打开或切换常用应用', '看应用是否正在运行', '从 Dock 拖文件到应用'],
    how: [
      '点应用图标会激活 / 打开应用；右键图标可看“选项 / 退出”等。',
      '如果自动隐藏，截图里可能看不到；可以先把鼠标移到屏幕边缘，或直接用 activate 打开应用。'
    ],
    confusions: ['用户常把 Dock 叫成“任务栏”；macOS 的正式叫法是程序坞 / Dock。它也不是启动台。']
  },
  {
    id: 'finder',
    term: '访达',
    english: 'Finder',
    aliases: ['Finder', '访达', '文件管理器', '资源管理器', '我的文件', '文件夹窗口'],
    what: 'macOS 的文件管理应用；浏览 / 整理文件与文件夹，也负责呈现桌面上的文件。',
    intents: ['打开下载 / 文档文件夹', '整理文件', '找某个文件'],
    how: ['优先直接用访达打开路径；也可以从菜单栏“前往 → 前往文件夹”输入路径。'],
    confusions: ['macOS 没有 Windows 资源管理器；文件管理应用叫访达（Finder）。']
  },
  {
    id: 'finder-sidebar',
    term: '访达边栏',
    english: 'Finder sidebar',
    aliases: ['边栏', '左边栏', '左侧栏', '侧边栏', '收藏栏', '位置列表'],
    what: '访达窗口左侧的收藏 / 位置 / 标签列表，例如最近、下载、桌面、iCloud 云盘。',
    intents: ['从左边栏打开下载 / 桌面', '把文件拖到边栏位置'],
    how: ['在访达窗口内部找；如果窗口没打开，先激活访达。'],
    confusions: ['不是工具栏，不是程序坞；也没有 Windows 的“资源管理器导航窗格”这个叫法。']
  },
  {
    id: 'launchpad',
    term: '启动台',
    english: 'Launchpad',
    aliases: ['Launchpad', '启动台', '开始菜单', '所有应用', '应用列表', '应用启动面板'],
    what: '全屏显示所有已安装应用图标的启动界面，可以按名称搜索。',
    intents: ['打开某个应用', '查看装了哪些应用'],
    how: ['用户说“开始菜单 / 所有应用”时，macOS 对应启动台，或直接聚焦搜索 / 访达的应用程序文件夹；不要照搬 Windows 开始菜单。'],
    confusions: ['不是菜单栏，也不是程序坞；启动台里的图标网格不是“桌面”。']
  },
  {
    id: 'spotlight',
    term: '聚焦',
    english: 'Spotlight',
    aliases: ['Spotlight', '聚焦', '聚焦搜索', '放大镜', '右上角放大镜', '全局搜索', '搜索框'],
    what: '系统全局搜索，快捷键通常是 ⌘Space（用户可能改过），可搜索应用、文件、计算、网页等。',
    intents: ['快速打开应用 / 文件', '搜索文件内容'],
    how: ['用户说“搜索”时先确认是应用内搜索还是系统搜索；系统搜索对应聚焦。打开后先确认聚焦搜索框再输入。'],
    confusions: ['不是浏览器地址栏，也不是访达里的搜索框。']
  },
  {
    id: 'control-center',
    term: '控制中心',
    english: 'Control Center',
    aliases: ['控制中心', '右上角开关', '快捷设置', 'WiFi 开关', '蓝牙开关', '音量开关', '亮度开关'],
    what: '菜单栏右侧的控制中心图标，集中放 Wi‑Fi、蓝牙、隔空投送、专注模式、显示、声音等开关。',
    intents: ['开关 Wi‑Fi / 蓝牙', '调亮度 / 音量', '开启专注模式'],
    how: ['先打开控制中心再点开关；用户只是要改某个设置时，系统设置也可以直接改。'],
    confusions: ['不是一个独立窗口；它从菜单栏状态区展开。']
  },
  {
    id: 'notification-center',
    term: '通知中心',
    english: 'Notification Center',
    aliases: ['通知中心', '通知栏', '消息中心', '右上角通知', '日历小组件'],
    what: '点菜单栏最右侧的日期 / 时间，或从触控板右缘向左滑，查看通知与小组件。',
    intents: ['查看最近的通知 / 提醒', '看日历、天气等小组件'],
    how: ['点击菜单栏时钟区域打开；通知弹窗本身可能是临时浮层，截图前要快。'],
    confusions: ['与知了自己的“收件箱 / 通知”不是同一个界面。']
  },
  {
    id: 'system-settings',
    term: '系统设置',
    english: 'System Settings',
    aliases: ['系统设置', '系统偏好设置', '偏好设置', '系统偏好', '设置面板', '控制面板', '隐私设置'],
    what: 'macOS 的系统级设置。Ventura 起官方中文叫“系统设置”，更早版本叫“系统偏好设置”。',
    intents: ['改权限、键盘、显示器、辅助功能、声音、网络', '找某个系统开关'],
    how: ['权限在“隐私与安全性”；辅助功能 / 屏幕录制 / 麦克风等改完后通常需要重启应用。'],
    confusions: ['“访达设置 / 应用设置”是具体应用自己的设置页，不是系统设置。']
  },
  {
    id: 'mission-control',
    term: '调度中心',
    english: 'Mission Control',
    aliases: ['调度中心', 'Mission Control', '多任务视图', '所有窗口', '窗口总览', '任务视图', '切窗口'],
    what: '查看所有空间和窗口的总览；可用三 / 四指上滑、F3 或 Control+↑（取决于设置）打开。',
    intents: ['找被挡住的窗口', '切换空间', '把窗口拖到另一个桌面'],
    how: ['先打开调度中心看全局，再选中窗口或空间；之后可能需要 observe 重新确认。'],
    confusions: ['不是 Windows 任务视图 / 任务管理器；也不同于应用切换器（⌘Tab）。']
  },
  {
    id: 'spaces',
    term: '空间',
    english: 'Spaces',
    aliases: ['空间', '桌面空间', '多个桌面', '虚拟桌面', '桌面 1', '桌面 2', '全屏空间', '切桌面'],
    what: '调度中心里的多个独立工作区；全屏应用会占用一个独立空间，可用 Control+←/→ 或手势切换。',
    intents: ['切到另一个桌面', '把窗口移到另一桌面', '回到之前的工作区'],
    how: ['多显示器时每个显示器可能各有一组空间；看当前窗口在哪个空间，不要只看显示器。'],
    confusions: ['“桌面”也可能指当前空间里的文件区域，而不是一个空间本身。']
  },
  {
    id: 'desktop',
    term: '桌面区域',
    english: 'desktop',
    aliases: ['桌面', '壁纸', '桌面图标', '桌面区域', '回到桌面'],
    what: '当前空间里窗口后面的文件 / 文件夹区域；“回到桌面”通常指让桌面显示出来。',
    intents: ['找桌面上的文件', '点桌面空白处', '把文件拖到桌面'],
    how: ['桌面文件由访达呈现；点桌面空白处通常会激活访达或清理焦点。'],
    confusions: ['用户说“桌面”时也可能指一个 Space（见“空间”）；记不清就确认。']
  },
  {
    id: 'stage-manager',
    term: '台前调度',
    english: 'Stage Manager',
    aliases: ['台前调度', 'Stage Manager', '舞台管理器'],
    what: '把窗口按应用分组、最近应用缩略图放在左侧的窗口管理方式，可在控制中心开关。',
    intents: ['整理窗口', '只看当前应用的一组窗口'],
    how: ['开 / 关都在控制中心；开启后窗口位置和可见性会变化，操作前先重新观察。'],
    confusions: ['不是调度中心；调度中心是总览所有窗口和空间，台前调度改变的是窗口摆放方式。']
  },
  {
    id: 'fullscreen',
    term: '全屏',
    english: 'fullscreen',
    aliases: ['全屏', '全屏显示', '铺满屏幕', '最大化', '放大窗口', '缩放窗口'],
    what: '点窗口绿键进入全屏，应用占用一个独立空间，菜单栏与程序坞通常自动隐藏。',
    intents: ['把窗口铺满屏幕', '退出全屏', '把窗口放到屏幕左右'],
    how: ['先确认用户要的是“全屏”还是“缩放窗口”；按住 Option 点绿键通常是缩放。退出全屏可用绿键、Esc 或 Control+⌘F（部分应用）。'],
    confusions: ['“最大化”不是 macOS 的正式窗口动作；它可能指缩放、全屏或铺满。']
  },
  {
    id: 'focus-dnd',
    term: '专注模式 / 勿扰模式',
    english: 'Focus / Do Not Disturb',
    aliases: ['专注模式', '勿扰模式', '勿扰', 'Focus', 'Do Not Disturb', '静音通知', '免打扰'],
    what: '控制中心里限制通知打扰的模式；开启后通知可能不弹窗、只在通知中心汇总。',
    intents: ['关闭通知打扰', '开 / 关免打扰'],
    how: ['在控制中心或系统设置 → 专注模式里切；改完观察菜单栏是否出现专注模式图标。'],
    confusions: ['与知了自己的安静时段 / 提醒设置是两套独立机制。']
  },
  {
    id: 'notification-badge',
    term: '角标（红点）',
    english: 'badge',
    aliases: ['角标', '红点', '小红点', '未读数', 'badge', '通知角标'],
    what: '应用图标、系统设置列表或程序坞图标上的数字 / 红点，表示有未处理内容。',
    intents: ['清掉红点', '看哪个应用有新通知'],
    how: ['角标通常是应用自己画的，不一定能通过 AX 清掉；需要进入应用处理或关闭通知。'],
    confusions: ['不是程序坞应用图标下方表示“正在运行”的小圆点。']
  },
  {
    id: 'menu-bar-clock',
    term: '菜单栏时钟',
    english: 'menu bar clock',
    aliases: ['时钟', '日期时间', '右上角时间', '右上角日期', '时间那里'],
    what: '菜单栏最右侧显示日期时间的区域；点开是通知中心。',
    intents: ['看今天星期几 / 日期', '打开通知中心'],
    how: ['时钟的显示格式在系统设置 → 控制中心 → 菜单栏时钟里。'],
    confusions: ['不是屏幕保护程序的时间，也不是应用内的时钟控件。']
  },
  {
    id: 'trash',
    term: '废纸篓',
    english: 'Trash',
    aliases: ['废纸篓', '回收站', '垃圾桶', '清空废纸篓'],
    what: '程序坞最右侧和访达边栏里的废纸篓；删除文件默认先移到这里。',
    intents: ['删除文件', '恢复误删文件', '清空废纸篓'],
    how: ['清空废纸篓前先确认用户意图；重要文件不要直接清空。'],
    confusions: ['不是“永久删除”的同义词；Windows 的“回收站”在这里叫废纸篓。']
  },
  {
    id: 'input-source',
    term: '输入法菜单',
    english: 'input menu',
    aliases: ['输入法', '输入法切换', '中英文切换', '候选条', '候选窗', 'abc', '拼音'],
    what: '菜单栏状态区里的输入法图标，以及打字时出现的候选条 / 候选窗。',
    intents: ['切换中英文输入法', '选择候选词'],
    how: ['输入法候选条可能是独立浮窗，不在前台应用的 AX 树里；切换输入法常用 Control+Space / Caps Lock（取决于设置），点击菜单栏输入法图标更直接。'],
    confusions: ['不是应用里的搜索框；也不是物理键盘。']
  },
  {
    id: 'context-menu',
    term: '上下文菜单',
    english: 'context menu',
    aliases: ['右键菜单', '上下文菜单', '右键', '二次点击', 'Control 点击'],
    what: '右键或 Control+点击弹出的菜单，内容取决于点中的对象。',
    intents: ['打开右键选项', '对文件 / 图标 / 文字做操作'],
    how: ['右键菜单通常是临时浮层；弹出后要尽快观察并选择，别用旧坐标。'],
    confusions: ['不是屏幕顶部的菜单栏菜单。']
  },
  {
    id: 'keyboard-modifiers',
    term: '修饰键',
    english: 'modifier keys',
    aliases: ['⌘', 'Command', 'Cmd', '⌥', 'Option', 'Alt', '⌃', 'Control', 'Ctrl', '⇧', 'Shift', '按键符号'],
    what: 'Mac 快捷键符号：⌘ = Command，⌥ = Option（等价 Alt），⌃ = Control，⇧ = Shift。',
    intents: ['执行快捷键', '看懂应用里的快捷键提示'],
    how: ['合成快捷键时根据符号选对修饰键；用户说 “Alt” 时在 macOS 上通常指 Option（⌥），不要误发 Control。'],
    confusions: ['Windows 的 Alt / Ctrl 与 Mac 的 Option / Command 不是一一对应。']
  },
  {
    id: 'privacy-permissions',
    term: '隐私与安全性权限',
    english: 'Privacy & Security permissions',
    aliases: ['辅助功能', '屏幕录制', '麦克风', '自动化', '隐私与安全性', '权限设置', '授权'],
    what: '系统设置 → 隐私与安全性下的权限列表：辅助功能、屏幕录制、麦克风、自动化等分别控制不同能力。',
    intents: ['给应用开权限', '修复应用不能控制电脑 / 抓屏 / 录音'],
    how: ['改完权限通常要退出并重启应用；知了自己也在设置 → 权限里显示当前状态。'],
    confusions: ['“自动化”是控制其他应用（AppleScript / System Events）的权限；“辅助功能”是模拟输入 / 读 AX 的权限，不是同一个开关。']
  },
  {
    id: 'notch',
    term: '刘海',
    english: 'notch',
    aliases: ['刘海', '刘海屏', '摄像头凹槽'],
    what: '部分 MacBook 屏幕顶部中央的摄像头凹槽，会占用菜单栏空间；状态图标太多时可能被挤到旁边或被隐藏。',
    intents: ['找被刘海挡住的菜单栏图标'],
    how: ['不要把刘海误当成菜单栏图标缺失；可以用第三方菜单栏管理工具或减少图标。'],
    confusions: ['不是应用窗口的一部分。']
  },
  {
    id: 'apple-menu',
    term: '苹果菜单',
    english: 'Apple menu',
    aliases: ['苹果菜单', '左上角苹果', '苹果图标', 'Apple 菜单'],
    what: '菜单栏最左端的苹果图标菜单：关于本机、系统设置、睡眠、重新启动、关机等。',
    intents: ['打开系统设置', '重启 / 关机', '看关于本机'],
    how: ['点击菜单栏最左侧苹果图标；不要和当前应用的“文件 / 编辑”菜单混在一起。'],
    confusions: ['不是应用自己的菜单，也不是启动台。']
  }
]

export const DESKTOP_TERM_MAP: Record<string, DesktopTerm> = Object.fromEntries(
  DESKTOP_TERMS.map((t) => [t.id, t])
)

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[，。；：、,!?;:()（）\[\]「」『』"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function scoreTerm(term: DesktopTerm, query: string): number {
  const q = normalize(query)
  if (!q) return 0
  const fields = [term.term, term.english, term.id, ...term.aliases].map(normalize).filter(Boolean)
  let score = 0
  for (const field of fields) {
    if (field === q) score = Math.max(score, 100)
    else if (field.includes(q)) score = Math.max(score, 80 + Math.min(20, field.length - q.length))
    else if (q.includes(field) && field.length >= 2) {
      score = Math.max(score, 60 + Math.min(20, field.length))
    }
  }
  // 对 “帮我点右上角状态栏里的 WiFi” 这类长句，按别名出现给分，避免只匹配整句。
  for (const alias of term.aliases) {
    const a = normalize(alias)
    if (a.length >= 2 && q.includes(a)) score = Math.max(score, 50 + Math.min(20, a.length))
  }
  return score
}

export function searchDesktopTerms(query: string, limit = 5): DesktopTerm[] {
  const q = normalize(query)
  if (!q) return []
  return DESKTOP_TERMS.map((term) => ({ term, score: scoreTerm(term, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.term.term.localeCompare(b.term.term, 'zh-CN'))
    .slice(0, Math.max(1, Math.min(20, limit)))
    .map((x) => x.term)
}

export function formatDesktopTerm(term: DesktopTerm): string {
  return [
    `【${term.term}】（${term.english}）`,
    `指：${term.what}`,
    `用户可能说：${term.aliases.join('、')}`,
    `常见意图：${term.intents.join('；')}`,
    `怎么找 / 做：${term.how.join('；')}`,
    `容易混淆：${term.confusions.join('；')}`
  ].join('\n')
}

export function lookupDesktopTerm(query: string): { terms: DesktopTerm[]; text: string } {
  const terms = searchDesktopTerms(query, 4)
  if (!terms.length) {
    return {
      terms: [],
      text: `没有找到与「${query}」匹配的桌面术语。可用的术语有：${DESKTOP_TERMS.map((t) => t.term).join('、')}。`
    }
  }
  return {
    terms,
    text: terms.map(formatDesktopTerm).join('\n\n')
  }
}

/**
 * 注入 Agent 系统提示的术语提示。始终给一份简短的“口径对齐”，
 * 任务描述里出现明确别名时再附上对应术语的详细说明，避免长任务每轮都背着整份词典。
 */
export function desktopGlossaryPrompt(goal: string): string {
  const lines = [
    '# 桌面术语对齐（用户口语 → 系统部件）',
    '- “最上面那条 / 顶部菜单 / 苹果菜单” = 菜单栏（menu bar）；它右侧的 Wi‑Fi、电池、时钟、第三方图标 = 菜单栏状态区 / 菜单栏图标（menu bar extras）。',
    '- “状态栏”不一定是同一个东西：可能指菜单栏右侧，也可能指应用窗口底部的状态栏。先看用户描述的位置；拿不准就问或调用 lookup_desktop_term。',
    '- “下面那一排 / 任务栏”通常 = 程序坞（Dock）；“所有应用 / 开始菜单”≈ 启动台；“放大镜搜索”= 聚焦（Spotlight）。',
    '- “红黄绿 / 左上角三个点” = 窗口控制按钮（红关、黄最小化、绿进入全屏；按住 Option 再点是缩放）。',
    '- “桌面”可能指当前空间里的文件区域，也可能指一个 Space（空间）；“调度中心”是窗口 / 空间总览，全屏应用占独立空间。',
    '- 不要把自己的猜测当成平台术语；用户说法与系统部件不一致时，先说明你理解的对应关系再操作。'
  ]
  const matched = searchDesktopTerms(goal, 2)
  if (matched.length) {
    lines.push('', '# 这次任务可能涉及的桌面术语')
    for (const term of matched) {
      lines.push(
        `- ${term.term}（${term.english}）：${term.what}${term.confusions.length ? ` 注意：${term.confusions[0]}` : ''}`
      )
    }
  }
  return lines.join('\n')
}
