import { describe, expect, it } from 'vitest'
import { partitionAgentMenu } from '../src/shared/agent-menu'

const PRIMARY_IDS = ['zhiliao', 'xiaomei', 'xiaogong', 'xiaomi']
const OTHER_IDS = [
  'xiaoju',
  'xiaodai',
  'xiaobu',
  'xiaohei',
  'xiaoxian',
  'xiaobai',
  'xiaolan',
  'xiaoniu',
  'xiaoli',
  'xiaozhe',
  'xiaoyin',
  'xiaobao'
]
const agents = [...PRIMARY_IDS, ...OTHER_IDS].map((id) => ({ id, name: id }))

describe('tray agent menu partitioning', () => {
  it('keeps the four built-in identities on the first level and folds the other twelve', () => {
    const { primary, more } = partitionAgentMenu(agents)
    expect(primary.map((a) => a.id)).toEqual(PRIMARY_IDS)
    expect(more.map((a) => a.id)).toEqual(OTHER_IDS)
    expect(more).toHaveLength(12)
  })

  it('preserves the caller order inside both groups', () => {
    const reversed = [...agents].reverse()
    const { primary, more } = partitionAgentMenu(reversed)
    expect(primary.map((a) => a.id)).toEqual([...PRIMARY_IDS].reverse())
    expect(more.map((a) => a.id)).toEqual([...OTHER_IDS].reverse())
  })

  it('backfills the first level when a built-in identity was deleted, and never exceeds four', () => {
    const withoutXiaomi = agents.filter((a) => a.id !== 'xiaomi')
    const { primary, more } = partitionAgentMenu(withoutXiaomi)
    expect(primary.map((a) => a.id)).toEqual([...PRIMARY_IDS.slice(0, 3), 'xiaoju'])
    expect(more).toHaveLength(11)
    expect(more.some((a) => a.id === 'xiaohei')).toBe(true)
  })

  it('shows every identity directly when there are at most four', () => {
    const { primary, more } = partitionAgentMenu(agents.slice(0, 3))
    expect(primary).toHaveLength(3)
    expect(more).toEqual([])
  })
})
