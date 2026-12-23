// The Code environment group: the shells a session can use, the terminal-agent CLIs installed here, and the
// launchpad's coding-activity numbers.
import type { Context, Hono } from 'hono'
import { isLocalRequest } from '../../auth'
import type { CodeShellsResponse } from '../../contract/code-shells'
import { agentAvailability, installAgent } from '../agent-availability'
import { isCustomShellRef } from '../shells/shell-ref'
import { type CodeRouteContext, codeError, readCodeBody } from './code-route-support'
import { CUSTOM_SHELL_HOST_ONLY, listShellOptions, shellAvailability } from './shell-choice'

export function registerEnvironmentRoutes(app: Hono, ctx: CodeRouteContext): void {
  app.get('/api/v1/code/shells', (c) => listShells(c, ctx))
  app.post('/api/v1/code/shells/validate', (c) => validateCustomShell(c, ctx))
  // Reported rather than guessed at, so the picker refuses a harness that would only fail at session-open. The labels
  // live in the web's CODE_AGENTS alone.
  app.get('/api/v1/code/agents', async (c) => c.json({ agents: await agentAvailability() }))
  app.post('/api/v1/code/agents/:id/install', installTerminalAgent)
  app.get('/api/v1/code/stats', (c) => {
    const q = c.req.query('range')
    const range = q === '30d' || q === '7d' ? q : 'all'
    return c.json(ctx.db.codeStats(range))
  })
}

/** The shells a new session can use (ADR-491). Detection is the catalog's (cached 60 s; ?refresh=1 bypasses it), and
 *  only ShellOption fields go out, never a program path. A custom default is reported unavailable to a remote caller,
 *  who may not use it (G-2), so its launchpad preselects Automatic instead of sending a default create would refuse. */
async function listShells(c: Context, { d }: CodeRouteContext): Promise<Response> {
  const defaultShell = d.store.snapshot().code.defaultShell
  const canUseCustom = isLocalRequest(c, d)
  const unusableCustomDefault = isCustomShellRef(defaultShell) && !canUseCustom
  const response: CodeShellsResponse = {
    shells: await listShellOptions(d.shells, { refresh: c.req.query('refresh') === '1' }),
    default: defaultShell,
    defaultAvailable: unusableCustomDefault ? false : (await shellAvailability(d.shells, defaultShell)).ok,
    canUseCustom,
  }
  return c.json(response)
}

/** Checks a custom shell path on disk for the Custom shell dialog. The host's alone (§3.4): a remote caller must not
 *  probe this computer's filesystem or point sessions at a program of their choosing. */
async function validateCustomShell(c: Context, { d }: CodeRouteContext): Promise<Response> {
  if (!isLocalRequest(c, d)) return codeError(c, 403, 'host_only', CUSTOM_SHELL_HOST_ONLY)
  const b = await readCodeBody<{ path?: unknown }>(c)
  if (b instanceof Response) return b
  if (typeof b.path !== 'string') return codeError(c, 400, 'invalid_input', 'path must be a string.')
  if (!d.shells) return codeError(c, 400, 'shell_unavailable', 'Shell detection is not available on this computer.')
  return c.json(await d.shells.validateCustom(b.path.trim()))
}

/** Runs a known terminal agent's own registered install command (cli-launch.ts's SUPPORTED): the client names only
 *  which agent, never a command. A JSON content type is required so the request is not CORS-simple: a website the
 *  user visits could otherwise fire `npm install -g` with no preflight, since cors() only sets headers and loopback is
 *  let in. The preflight then fails, as /api answers no other origin's (server.ts). */
async function installTerminalAgent(c: Context): Promise<Response> {
  if (!(c.req.header('content-type') ?? '').toLowerCase().includes('application/json')) {
    return codeError(c, 400, 'unsupported_media_type', 'This endpoint requires Content-Type: application/json.')
  }
  const result = await installAgent(c.req.param('id') ?? '')
  if (!result.ok) return codeError(c, 400, 'install_failed', result.message)
  return c.json({ ok: true }, 200)
}
