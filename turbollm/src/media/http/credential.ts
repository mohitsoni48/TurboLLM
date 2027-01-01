// Who is calling a media route (MGEN-C-070, MGEN-C-111): the owner (this computer, or a key without a grant), a
// remote-access credential, or a Turbo Link token, with its capabilities and the identity its records carry.
import type { Context } from 'hono'
import { grantKind, resolveKey } from '../../auth'
import type { ApiKey, DeepReadonly } from '../../config/config'
import type { Deps } from '../../deps'
import type { MediaCredential } from '../domain/access'

export const OWNER: MediaCredential = { kind: 'owner', grant: null, identity: 'owner' }

/** The credential of a request on the daemon's own API (`/api/v1`). */
export function apiCredential(c: Context, d: Deps): MediaCredential {
  const key = resolveKey(c, d)
  if (!key?.grant) return OWNER
  return { kind: grantKind(key) === 'remote' ? 'remote' : 'link', grant: [...key.grant.capabilities], identity: key.id }
}

/** The credential of a request through the Turbo Link façade (`/api/link/v1`): always a link token. */
export function linkCredential(key: DeepReadonly<ApiKey>): MediaCredential {
  return { kind: 'link', grant: key.grant ? [...key.grant.capabilities] : null, identity: key.id }
}

/** A forwarded origin as the media host records it: naming the link token it came through, by ID and name
 *  (MGEN-C-005.5, MGEN-C-055.4). Any other origin is kept as sent. */
export function linkOrigin(key: DeepReadonly<ApiKey>, origin: Record<string, unknown>): Record<string, unknown> {
  return origin.kind === 'forwarded' ? { ...origin, link: key.id, link_name: key.name } : origin
}
