// Capability and visibility per credential kind (MGEN-C-070, MGEN-C-071, MGEN-C-111, MSTI-C-105). An owner key (no
// grant) may do everything; a scoped credential needs `media:generate` for job, media, summary and notice actions; a
// Turbo Link token sees only records that carry its identity, and so does a remote-access credential where the caller
// asks for its own records only (the API's videos, MGAP-C-046). Media items are narrower (`itemView`): a
// remote-access credential reaches the ones it made and, with `models:use`, the ones chats show. The ComfyUI start
// settings change only from this computer.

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

/** Which records a reader asks for: every record its credential may reach, or only its own (a remote-access
 *  credential's API videos). */
export type VisibilityScope = 'all_records' | 'own_records'

/** Whether a credential may see a record carrying `recordIdentity`: a link token sees only its own, and with
 *  `own_records` a remote-access credential too. */
export function maySee(credential: MediaCredential, recordIdentity: string | undefined, scope: VisibilityScope = 'all_records'): boolean {
  if (recordIdentity === undefined || recordIdentity === credential.identity) return true
  if (credential.kind === 'link') return false
  return !(scope === 'own_records' && credential.kind === 'remote')
}

/** Which media items a narrowed credential reaches: those it made and, with `orChatItems`, those a
 *  chat shows. */
export interface ItemView {
  identity: string
  orChatItems: boolean
}

export const CHAT_READ = 'models:use'

/** The credential's view of media items; undefined when it reaches every one. A link token reaches only its own; a
 *  remote-access credential also the items chats show, when it may read chats. */
export function itemView(credential: MediaCredential): ItemView | undefined {
  if (credential.kind === 'owner') return undefined
  return { identity: credential.identity, orChatItems: credential.kind === 'remote' && holds(credential, CHAT_READ) }
}

/** Whether the credential may reach the media item. */
export function maySeeItem(credential: MediaCredential, item: { credential: string; inChat: boolean }): boolean {
  const view = itemView(credential)
  return !view || view.identity === item.credential || (view.orChatItems && item.inChat)
}

function holds(credential: MediaCredential, capability: string): boolean {
  return credential.grant === null || credential.grant.includes(capability)
}
