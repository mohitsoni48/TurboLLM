// mgwf_access over the planned domain/workflow-access.ts: workflow writes need config:write and are closed to linked
// devices whatever their grant; the capabilities read needs media:generate; a credential with no grant is allowed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

type CredentialKind = 'owner' | 'remote' | 'link'

interface WorkflowAccessRequest {
  credentialKind: CredentialKind
  grant: string[] | null
  action: string
}

type WorkflowAccessDecision = { result: 'allowed' } | { result: 'refused'; capability: string | null; category?: string }

type WorkflowAccess = (request: WorkflowAccessRequest) => WorkflowAccessDecision

interface VectorRequest {
  credential: CredentialKind
  grant: string[] | null
  action: string
}

const vectors = loadMgwfVectors<VectorRequest, WorkflowAccessDecision>('mgwf_access')

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const workflowAccess = await seamFunction<WorkflowAccess>('media/workflows/domain/workflow-access.ts', 'workflowAccess', mgwfCaseCriteria(vectors, entry))
    const { credential, grant, action } = entry.input
    assert.deepEqual(workflowAccess({ credentialKind: credential, grant, action }), entry.expect)
  })
}
