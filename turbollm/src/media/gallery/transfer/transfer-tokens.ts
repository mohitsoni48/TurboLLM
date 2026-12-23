// The transfer addresses of the gallery (SF-4, plan section 5; security note in docs/stack-decision.md): a random
// token stands in for the credential on `GET /api/v1/media-transfer/:token`, which a browser's download manager or
// media element fetches without one. A token names what it serves and is bound to the credential that asked for it:
// it serves nothing once that credential is revoked or loses `media:generate`. A download or export address is used
// once (a download once a response has delivered its last byte, SF-61) and lives 60 s; a view address lives 10
// minutes and may be reused. A run log address (downloads-safety DLSF-C-106) is used once, spent when its request
// starts, and lives value:dlsf.address.lifetime_s. Tokens are held in memory only, so a restart voids them all.
import { randomBytes } from 'node:crypto'
import type { MediaClock } from '../../clock'
import { GALLERY_VALUES } from '../domain/gallery-values'

export type TransferTarget =
  | { kind: 'media'; mediaId: string; purpose: 'download' | 'view'; tz: string }
  | { kind: 'export'; conversationId: string; includeMedia: boolean; tz: string }
  | { kind: 'run_log' }

/** `value:dlsf.address.lifetime_s`: how long a run log address lives. */
export const RUN_LOG_ADDRESS_MS = 60_000

export interface IssuedToken {
  token: string
  expiresAt: number
}

interface Held {
  target: TransferTarget
  /** The API key that asked, or null for the owner on this computer. */
  keyId: string | null
  expiresAt: number
  reusable: boolean
}

/** Tokens held at once; the oldest go first past it, so a caller cannot fill memory with addresses. */
const MAX_HELD = 10_000
const TOKEN_BYTES = 32

export class TransferTokens {
  private readonly held = new Map<string, Held>()

  constructor(private readonly clock: MediaClock) {}

  issue(target: TransferTarget, keyId: string | null): IssuedToken {
    this.prune()
    const reusable = target.kind === 'media' && target.purpose === 'view'
    const expiresAt = this.clock.now() + lifetimeOf(target)
    const token = randomBytes(TOKEN_BYTES).toString('base64url')
    this.held.set(token, { target, keyId, expiresAt, reusable })
    return { token, expiresAt }
  }

  /** The target of a live token; null when unknown, expired, spent or revoked. A single-use token stays live until
   *  `spend` (SF-61: an interrupted download resumes on the same address while it lives).
   *  `keyStillValid` says whether the bound key still exists and may still reach the target. */
  find(token: string, keyStillValid: (keyId: string, target: TransferTarget) => boolean): TransferTarget | null {
    const held = this.held.get(token)
    if (!held) return null
    if (this.clock.now() > held.expiresAt || (held.keyId !== null && !keyStillValid(held.keyId, held.target))) {
      this.held.delete(token)
      return null
    }
    return held.target
  }

  /** Uses up a single-use token once its one delivery is complete; a reusable token stays live. */
  spend(token: string): void {
    if (this.held.get(token)?.reusable === false) this.held.delete(token)
  }

  private prune(): void {
    const now = this.clock.now()
    for (const [token, held] of this.held) if (now > held.expiresAt) this.held.delete(token)
    while (this.held.size >= MAX_HELD) {
      const oldest = this.held.keys().next().value
      if (oldest === undefined) break
      this.held.delete(oldest)
    }
  }
}

function lifetimeOf(target: TransferTarget): number {
  if (target.kind === 'run_log') return RUN_LOG_ADDRESS_MS
  if (target.kind === 'media' && target.purpose === 'view') return GALLERY_VALUES.viewAddressMs
  return GALLERY_VALUES.downloadAddressMs
}
