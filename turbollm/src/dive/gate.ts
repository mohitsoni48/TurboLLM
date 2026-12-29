import type { Context } from 'hono'
import { isLocalRequest } from '../auth'
import type { Deps } from '../deps'

/** The one predicate every Turbo Dive surface asks before doing anything.
 *
 *  Turbo Dive clicks and types in the user's own programs, so it ships behind `daemon.experimental.dive`, off by
 *  default, and even when on it only shows where to click until the user has agreed to more in its own window.
 *
 *  **Windows only.** It reads other programs through Windows' UI Automation. A set TURBOLLM_DIVE_PATH lets a developer
 *  run it elsewhere: the program also has a Linux (X11, AT-SPI) side, for tests.
 *
 *  **Fails closed**, as sandbox/gate.ts does: no `experimental` block reads as off. */
export function isDiveEnabled(d: Pick<Deps, 'store'>, supported = diveSupported()): boolean {
  if (!supported) return false
  const daemon = d.store.read().daemon as { experimental?: { dive?: boolean } } | undefined
  return daemon?.experimental?.dive === true
}

/** Whether this machine can run Turbo Dive at all, flag aside. */
export function diveSupported(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  return platform === 'win32' || (platform !== 'android' && !!env.TURBOLLM_DIVE_PATH)
}

/** Set on the model calls Turbo Dive makes (dive/crates/runtime/src/gateway.rs). They hold what is on the user's
 *  screen and what they asked for, so the request log keeps no bodies of them. */
const DIVE_HEADER = 'x-turbo-dive'

/** Whether a model call is Turbo Dive's. Only while it is on and from this computer: nobody else may keep their requests
 *  out of the log by sending its header. */
export function isFromDive(c: Context, d: Deps): boolean {
  return c.req.header(DIVE_HEADER) !== undefined && !!d.dive && isDiveEnabled(d, true) && isLocalRequest(c, d)
}
