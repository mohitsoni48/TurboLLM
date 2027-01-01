// The media-store-integrity vectors that judge or decide without a daemon: every case of `msti_store_judge` run through
// the TypeScript port the flows judge with (so a flow is judged exactly as the reference judges), and every case of
// `msti_visibility` run through the parent's one visibility rule, `maySee(credential, recordIdentity, scope)` in
// domain/access.ts with the scope of the seam plan (§5: 'all_records' | 'own_records'). The serve vectors are judged
// through the routes in the contract checks; the delete vectors in msti-delete-vectors.test.ts.
//
// Run: npx tsx --test src/media/test/integrity/msti-vectors.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { seamFunction } from '../test-support/seam'
import { judgeStore, type StoreAttempt, type StoreVerdict } from './test-support/store-judge'

const VECTORS = fileURLToPath(new URL('../../../../../specs/media-store-integrity/validation/vectors/', import.meta.url))
const CALLER = 'credential-caller'
const SOMEONE_ELSE = 'credential-someone-else'

interface VectorCase<I, E> {
  id: string
  note: string
  input: I
  expect: E
}

function cases<I, E>(name: string): VectorCase<I, E>[] {
  return (JSON.parse(readFileSync(`${VECTORS}${name}.json`, 'utf8')) as { cases: VectorCase<I, E>[] }).cases
}

/** The criterion IDs a case's note names, or the family the vector file serves. */
function criteriaOf(note: string, family: string): string {
  const named = note.match(/MSTI-C-\d{3}\.\d+/g)
  return named ? [...new Set(named)].join(' ') : family
}

for (const entry of cases<StoreAttempt, StoreVerdict>('msti_store_judge')) {
  test(`${criteriaOf(entry.note, 'MSTI-C-002.1')} msti_store_judge ${entry.id} ${entry.note}`, () => {
    assert.deepEqual(judgeStore(entry.input), entry.expect)
  })
}

type Scope = 'all_records' | 'own_records'
type MaySee = (credential: { kind: string; grant: readonly string[] | null; identity: string }, recordIdentity: string | undefined, scope?: Scope) => boolean

interface VisibilityInput {
  credential: 'owner' | 'remote' | 'link'
  is_own_record: boolean
  own_only: boolean
}

for (const entry of cases<VisibilityInput, { sees: boolean }>('msti_visibility')) {
  test(`${criteriaOf(entry.note, 'MSTI-C-006.1')} msti_visibility ${entry.id} ${entry.note}`, async () => {
    const maySee = await seamFunction<MaySee>('media/domain/access.ts', 'maySee', entry.id)
    const credential = { kind: entry.input.credential, grant: entry.input.credential === 'owner' ? null : ['media:generate'], identity: CALLER }
    const scope: Scope = entry.input.own_only ? 'own_records' : 'all_records'
    assert.equal(maySee(credential, entry.input.is_own_record ? CALLER : SOMEONE_ELSE, scope), entry.expect.sees)
  })
}
