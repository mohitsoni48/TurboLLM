// mgen_access over the planned domain/access.ts: capability and visibility per credential kind, and the start
// settings that only a client on this computer may change.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

interface Credential {
  kind: 'owner' | 'remote' | 'link'
  grant: string[] | null
  identity: string
}

interface AccessRequest {
  credential: Credential
  action: string
  recordIdentity?: string
  fromThisComputer?: boolean
}

interface AccessDecision {
  result: 'allowed' | 'permission_denied' | 'not_found' | 'local_only'
  capability: string | null
}

type DecideAccess = (request: AccessRequest) => AccessDecision

interface VectorRequest {
  credential: Credential
  action: string
  record_identity?: string
  from_this_computer?: boolean
}

const vectors = loadVectors<VectorRequest, AccessDecision>('mgen_access')

function requestOf(input: VectorRequest): AccessRequest {
  return {
    credential: input.credential,
    action: input.action,
    ...(input.record_identity === undefined ? {} : { recordIdentity: input.record_identity }),
    ...(input.from_this_computer === undefined ? {} : { fromThisComputer: input.from_this_computer }),
  }
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const decideAccess = await seamFunction<DecideAccess>('media/domain/access.ts', 'decideAccess', caseCriteria(vectors, entry))

    assert.deepEqual(decideAccess(requestOf(entry.input)), entry.expect)
  })
}
