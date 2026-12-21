// mgen_grant_migration over the planned domain/grant-migration.ts: only a link token holding exactly the previous full
// preset gains media:generate, and running the migration again changes nothing.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

interface GrantedKey {
  id: string
  grant: null | { kind?: 'link' | 'remote'; capabilities: string[] }
}

type MigrateGrants = (keys: GrantedKey[], previousFullPreset: string[]) => GrantedKey[]

interface VectorMigration {
  previous_full_preset: string[]
  runs?: number
  keys: GrantedKey[]
}

const vectors = loadVectors<VectorMigration, { capabilities: Record<string, string[] | null> }>('mgen_grant_migration')

function capabilitiesOf(keys: GrantedKey[]): Record<string, string[] | null> {
  return Object.fromEntries(keys.map((key) => [key.id, key.grant && [...new Set(key.grant.capabilities)].sort()]))
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const migrateGrants = await seamFunction<MigrateGrants>('media/domain/grant-migration.ts', 'migrateGrants', caseCriteria(vectors, entry))
    let keys = structuredClone(entry.input.keys)

    for (let run = 0; run < (entry.input.runs ?? 1); run++) keys = migrateGrants(keys, entry.input.previous_full_preset)

    assert.deepEqual({ capabilities: capabilitiesOf(keys) }, entry.expect)
    for (const key of keys.filter((each) => each.grant)) {
      const capabilities = key.grant?.capabilities ?? []
      assert.equal(capabilities.length, new Set(capabilities).size, `key ${key.id} lists each capability once`)
    }
  })
}
