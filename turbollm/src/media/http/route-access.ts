// The access check every media route makes (MGEN-C-070, MGEN-C-071, MGEN-C-111): the credential needs
// `media:generate`, and a Turbo Link token reaches only records carrying its identity; anything else is not found.
import type { Context } from 'hono'
import { decideAccess, type MediaCredential } from '../domain/access'
import { refuse } from './refusal'

export type CredentialOf = (c: Context) => MediaCredential

/** Mounts the same media routes on the daemon's API and on the Turbo Link façade. */
export interface MediaMount {
  /** `/api/v1` or `/api/link/v1`. */
  prefix: string
  credentialOf: CredentialOf
  /** The origin a job or registration is recorded with: a forwarded one names the link it came through. */
  originOf(c: Context, origin: Record<string, unknown>): Record<string, unknown>
}

/** The refusal for `action`, or null when the credential may do it. */
export function denied(c: Context, credential: MediaCredential, action: string, recordIdentity?: string): Response | null {
  const decision = decideAccess({ credential, action, recordIdentity })
  if (decision.result === 'allowed') return null
  if (decision.result === 'not_found') return notFound(c)
  return refuse(c, 'permission_denied', { capability: decision.capability ?? undefined })
}

export function notFound(c: Context): Response {
  return c.json({ error: { category: 'not_found', code: 'not_found', reason: 'Not found' } }, 404)
}
