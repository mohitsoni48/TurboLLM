// The capabilities a caller holds, as the credential read answers them (CHEF-C-090, CHEF-C-109): a remote-access token
// holds exactly what its grant lists; every other caller lanAuth admits (the host's own page, an identity login, an
// API key with no grant, a peer on an open LAN) holds every capability the daemon defines, which is what lanAuth lets
// them do today (CHEF-PLAN-SF-7). Pure: the caller's key is handed in.
import { grantKind } from './auth'
import type { ApiKey, DeepReadonly } from './config/config'
import { hasCapability } from './link/capabilities'
import { LINK_CAPABILITIES, type LinkCapability } from './link/types'

/** `key` is the remote-access token the request presented, or undefined for any other admitted caller. */
export function callerCapabilities(key: DeepReadonly<ApiKey> | undefined): LinkCapability[] {
  if (!key || grantKind(key) !== 'remote') return [...LINK_CAPABILITIES]
  return LINK_CAPABILITIES.filter((cap) => hasCapability(key, cap))
}
