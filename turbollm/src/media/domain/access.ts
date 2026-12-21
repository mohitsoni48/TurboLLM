// Capability and visibility per credential kind (MGEN-C-070, MGEN-C-071, MGEN-C-111). An owner key (no grant) may do
// everything; a scoped credential needs `media:generate` for job, media, summary and notice actions; a Turbo Link
// token sees only records that carry its identity; the ComfyUI start settings change only from this computer.

export const MEDIA_CAPABILITY = 'media:generate'
export const CONFIG_WRITE = 'config:write'

export type CredentialKind = 'owner' | 'remote' | 'link'

export interface MediaCredential {
  kind: CredentialKind
  /** The capabilities of a scoped credential; null for an owner key. */
  grant: readonly string[] | null
  identity: string
}

export interface AccessRequest {
  credential: MediaCredential
  action: string
  recordIdentity?: string
  fromThisComputer?: boolean
}

export interface AccessDecision {
  result: 'allowed' | 'permission_denied' | 'not_found' | 'local_only'
  capability: string | null
}

const ALLOWED: AccessDecision = { result: 'allowed', capability: null }

export function decideAccess(request: AccessRequest): AccessDecision {
  if (request.action === 'start_settings_write') {
    return request.fromThisComputer ? ALLOWED : { result: 'local_only', capability: null }
  }
  const capability = request.action === 'settings_write' ? CONFIG_WRITE : MEDIA_CAPABILITY
  if (!holds(request.credential, capability)) return { result: 'permission_denied', capability }
  if (capability === MEDIA_CAPABILITY && !maySee(request.credential, request.recordIdentity)) {
    return { result: 'not_found', capability: null }
  }
  return ALLOWED
}

/** Whether a credential may see a record carrying `recordIdentity` (a link token sees only its own). */
export function maySee(credential: MediaCredential, recordIdentity: string | undefined): boolean {
  if (credential.kind !== 'link' || recordIdentity === undefined) return true
  return recordIdentity === credential.identity
}

function holds(credential: MediaCredential, capability: string): boolean {
  return credential.grant === null || credential.grant.includes(capability)
}
