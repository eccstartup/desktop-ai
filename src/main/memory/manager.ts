import { MAIN_AGENT_ID } from '../../shared/agents'
import { readJsonl, writeJsonl } from '../store'
import { MemoryManager as CoreMemory } from '../../../vendor/zhiliao-core/src/memory'

export { tokenize, Bm25Index, sensitiveHit } from '../../../vendor/zhiliao-core/src/memory'

export class MemoryManager extends CoreMemory {
  constructor() {
    super({ read: readJsonl, write: writeJsonl }, MAIN_AGENT_ID)
  }
}

export const memoryManager = new MemoryManager()
