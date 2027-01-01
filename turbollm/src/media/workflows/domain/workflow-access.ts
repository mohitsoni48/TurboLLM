// Who may read workflow capabilities and who may change workflows and model files (MGWF-C-070, MGWF-C-109): the read
// needs `media:generate`; every write needs `config:write` and is refused to a Turbo Link token whatever its grant; a
// credential with no grant is allowed.

export type CredentialKind = 'owner' | 'remote' | 'link'

export const WORKFLOW_WRITES = [
  'import',
  'edit',
  'replace',
  'delete',
  'choose_active',
  'download_start',
  'download_pause',
  'download_resume',
  'download_cancel',
  'remove_models',
] as const

export type WorkflowAccessDecision =
  | { result: 'allowed' }
  | { result: 'refused'; capability: string | null }
  | { result: 'refused'; category: 'permission_denied'; capability: 'media:generate' }

export function workflowAccess(request: { credentialKind: CredentialKind; grant: readonly string[] | null; action: string }): WorkflowAccessDecision {
  const { grant, action } = request
  if (action === 'read_capabilities') {
    if (grant === null || grant.includes('media:generate')) return { result: 'allowed' }
    return { result: 'refused', category: 'permission_denied', capability: 'media:generate' }
  }
  if (!(WORKFLOW_WRITES as readonly string[]).includes(action)) throw new Error(`unknown workflow action ${action}`)
  if (request.credentialKind === 'link') return { result: 'refused', capability: null }
  if (grant === null || grant.includes('config:write')) return { result: 'allowed' }
  return { result: 'refused', capability: 'config:write' }
}
