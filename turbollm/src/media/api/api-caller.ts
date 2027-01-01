// Who calls a media API endpoint (MGAP-C-046, MGAP-C-050.3, MGAP-C-091; SF-69): this computer with no key records
// `owner`, as the parent's own routes do; an API key without a grant, and a remote-access credential, record their key
// ID, so two keys are two callers for Idempotency-Key and the video list.
import type { Context } from 'hono'
import { grantKind, resolveKey } from '../../auth'
import type { Deps } from '../../deps'
import type { MediaCredential } from '../domain/access'
import { OWNER } from '../http/credential'

export type CallerKind = 'loopback' | 'ungranted' | 'remote'

export interface ApiCaller {
  kind: CallerKind
  /** The identity the caller's jobs and videos record. */
  identity: string
  /** The caller as the parent's job reads see it. */
  credential: MediaCredential
}

export function mediaApiCaller(c: Context, d: Deps): ApiCaller {
  const key = resolveKey(c, d)
  if (!key) return { kind: 'loopback', identity: OWNER.identity, credential: OWNER }
  if (grantKind(key) === 'none') return { kind: 'ungranted', identity: key.id, credential: { kind: 'owner', grant: null, identity: key.id } }
  const grant = key.grant ? [...key.grant.capabilities] : []
  return { kind: 'remote', identity: key.id, credential: { kind: 'remote', grant, identity: key.id } }
}
