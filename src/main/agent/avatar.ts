import { SUBAGENT_AVATAR_IDS } from '../../shared/agent'

/** 任务文本命中这些关键词时，使用对应的语义化形象。 */
const KEYWORDS: Array<[RegExp, string]> = [
  [/网络|搜索|网页|联网/, 'xiaoqing'],
  [/复核|检查|review/, 'xiaopiao'],
  [/计划|拆解|规划/, 'xiaohu'],
  [/记忆|笔记|记录/, 'xiaosong'],
  [/文件|归档|整理/, 'xiaomi'],
  [/代码|命令|脚本|编程/, 'xiaozhu'],
  [/翻译|转述/, 'xiaoying'],
  [/看图|OCR|图片/, 'xiaobian'],
  [/听写|语音/, 'xiaofu'],
  [/通知|信使|提醒/, 'xiaoge'],
  [/备份|回滚/, 'xiaogui'],
  [/摘要|灵感|点子/, 'xiaoying2'],
  [/数据|表格|统计/, 'xiaotang']
]

/**
 * 选择子代理形象。
 * - review 固定按文本落在狸花猫（安全）或玳瑁猫；
 * - 命中关键词时使用语义对应形象，不消耗轮换游标；
 * - 都没命中时在 15 套形象里轮换，避免 research/worker 每次都落到默认橘猫。
 */
export function pickSubagentAvatar(
  mode: string,
  text: string,
  cursor: number
): { avatar: string; nextCursor: number } {
  if (mode === 'review') {
    return { avatar: /安全|边界|权限/.test(text) ? 'xiaoxiao' : 'xiaopiao', nextCursor: cursor }
  }
  for (const [re, avatar] of KEYWORDS) {
    if (re.test(text)) return { avatar, nextCursor: cursor }
  }
  const index =
    ((cursor % SUBAGENT_AVATAR_IDS.length) + SUBAGENT_AVATAR_IDS.length) % SUBAGENT_AVATAR_IDS.length
  return {
    avatar: SUBAGENT_AVATAR_IDS[index],
    nextCursor: (index + 1) % SUBAGENT_AVATAR_IDS.length
  }
}
