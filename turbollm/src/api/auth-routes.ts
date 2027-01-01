// The credential read (CHEF-C-090, CHEF-C-109): `GET /api/v1/auth/whoami` answers the capabilities of the caller
// lanAuth admitted, and nothing else (no token, key or secret). lanAuth admits a remote-access token here without a
// capability check, so a token is told what it may do whatever its grant holds; a caller it refuses is refused as on
// every other `/api/v1/` route.
import type { Hono } from 'hono'
import { remoteGrantRequest, resolveKey, WHOAMI_PATH } from '../auth'
import { callerCapabilities } from '../auth-capabilities'
import type { Deps } from '../deps'

export function registerAuthRoutes(app: Hono, d: Deps): void {
  app.get(WHOAMI_PATH, (c) => {
    const key = remoteGrantRequest() ? resolveKey(c, d) : undefined
    return c.json({ capabilities: callerCapabilities(key) })
  })
}
