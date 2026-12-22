// mgch_skill_store over agents/skills.ts: `reservedSkillIdRefusal(id)` (plan section 3) names the refusal of the IDs
// `image` and `video`, and SkillStore.write, the single boundary every create and import path goes through, stores
// nothing for them. A create uses its given ID; an import derives the ID from its name with the existing toSkillId.
// Each case writes into its own empty skill library, so `stored` is what the library holds afterwards.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SkillStore, toSkillId } from '../../../agents/skills'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'

type SkillStoreInput = { operation: 'create'; id: string } | { operation: 'import'; name: string }

interface ReservedIdRefusal {
  key: 'mgch.skill.reserved_id'
  id: string
}

type ReservedSkillIdRefusal = (id: string) => ReservedIdRefusal | null

const vectors = loadChatVectors<SkillStoreInput, { id: string; stored: boolean; refusal: ReservedIdRefusal | null }>('mgch_skill_store')

function skillIdOf(input: SkillStoreInput): string {
  return input.operation === 'create' ? input.id : toSkillId(input.name)
}

/** Writes the skill through the store's boundary and answers whether the library holds it afterwards. A refused
 *  write is expected to throw; the test judges the outcome by what is stored, not by the throw. */
function storedAfterWrite(id: string, name: string): boolean {
  const dataDir = mkdtempSync(join(tmpdir(), 'mgch-skill-store-'))
  try {
    const store = new SkillStore(dataDir)
    let writeError: unknown = null
    try {
      store.write({ id, name, description: 'd', instructions: 'Describe things.', tools: [] })
    } catch (error) {
      writeError = error
    }
    const stored = store.has(id)
    assert.ok(stored || writeError instanceof Error, `skill ${id} was neither stored nor refused with an error`)
    return stored
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
}

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const reservedSkillIdRefusal = await seamFunction<ReservedSkillIdRefusal>('agents/skills.ts', 'reservedSkillIdRefusal', chatCaseCriteria(vectors, entry))
    const id = skillIdOf(entry.input)
    const name = entry.input.operation === 'create' ? entry.input.id : entry.input.name

    assert.deepEqual({ id, stored: storedAfterWrite(id, name), refusal: reservedSkillIdRefusal(id) }, entry.expect)
  })
}
