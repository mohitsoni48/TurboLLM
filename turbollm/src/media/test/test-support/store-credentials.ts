// Shared assertions and fixtures of the access checks: the `permission_denied` failure of MGEN-C-070 and the link
// tokens of flow:mgen-link-token-migration as the previous release stored them.
import assert from 'node:assert/strict'
import type { ApiKey } from '../../../config/config'
import { generateApiKey } from '../../../auth'
import type { CallResult } from './contract-client'
import { specStrings } from './vectors'

/** The full preset as releases before media generation defined it (link/capabilities.ts before this release). */
export const PREVIOUS_FULL = ['models:use', 'models:wake', 'models:load', 'models:unload', 'downloads:read', 'downloads:write', 'config:read', 'config:write']

/** Fails unless `answer` is the media refusal naming `capability` (MGEN-C-070, mgen.error.permission_denied). */
export function assertPermissionDenied(answer: Pick<CallResult<unknown>, 'status' | 'body'>, capability: string, what: string): void {
  const failure = (answer.body as { error?: Record<string, unknown> }).error ?? {}
  const reason = specStrings()['mgen.error.permission_denied'].replace('{capability}', capability)
  assert.deepEqual(
    { status: answer.status, category: failure.category, reason: failure.reason, capability: failure.capability },
    { status: 403, category: 'permission_denied', reason, capability },
    `${what} is refused with permission_denied naming ${capability}`,
  )
}

export interface StoredKey {
  key: ApiKey
  token: string
}

/** A stored key with `grant` (none = an owner key) and its raw token. */
export function storedKey(name: string, grant?: { kind?: 'link' | 'remote'; capabilities: string[] }): StoredKey {
  const { full, hash, prefix } = generateApiKey()
  const key = { id: `key-${name}`, name, hash, prefix, createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, ...(grant ? { grant } : {}) }
  return { key: key as ApiKey, token: full }
}
