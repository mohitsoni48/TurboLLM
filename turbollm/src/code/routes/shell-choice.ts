// The shell a built-in-agent Code session runs in (ADR-491): chosen and checked before anything is made, so a refused
// shell leaves nothing behind. A custom path is the host's alone (§3.4); there is never a silent fallback to Automatic.
import type { Context } from 'hono'
import { isLocalRequest } from '../../auth'
import type { Deps } from '../../deps'
import { AUTO_OPTION, shellNotAvailableMessage } from '../shells/catalog'
import { shellUnavailableMessage } from '../shells/resolve-session'
import { formatShellRef, parseShellRef } from '../shells/shell-ref'
import type { ResolveRefusalCode, ShellCatalogPort } from '../shells/types'

export const CUSTOM_SHELL_HOST_ONLY = 'Custom shell paths can only be chosen on the computer running TurboLLM.'

type ShellAvailability = { ok: true } | { ok: false; code: ResolveRefusalCode; message: string }

export type ShellChoice = { ok: true; ref: string } | { ok: false; status: 400 | 403 | 503; code: string; message: string }

/** A timed-out shell detection is answered as retryable (503), whatever status a gone shell gets on that route. */
export function shellRefusalStatus<Gone extends 400 | 409>(code: string, goneStatus: Gone): Gone | 503 {
  return code === 'shell_detection_incomplete' ? 503 : goneStatus
}

/** The shell a new session starts in: the one asked for, or the configured default (ADR-283 snapshot). A custom
 *  path is refused to a remote caller whether asked for or inherited from the default (G-2). */
export async function chooseNewSessionShell(c: Context, d: Deps, requested: string | undefined): Promise<ShellChoice> {
  const explicit = requested?.trim()
  if (explicit) return checkShellChoice(c, d, explicit, async () => CUSTOM_SHELL_HOST_ONLY)
  // The config loader already turns a missing or unreadable default into 'auto'.
  return checkShellChoice(c, d, d.store.snapshot().code.defaultShell || 'auto', () => customDefaultRefusal(d.shells))
}

/** The shell a fork runs in, checked before its worktree exists: the one asked for, checked like a new session's, or
 *  else the original's. An inherited shell must still be available, so a doomed fork is refused rather than made;
 *  inheriting is not choosing, so a remote caller may inherit a custom path. */
export async function chooseForkShell(c: Context, d: Deps, requested: string | undefined, inherited: string | undefined): Promise<ShellChoice> {
  const explicit = requested?.trim()
  if (explicit) return checkShellChoice(c, d, explicit, async () => CUSTOM_SHELL_HOST_ONLY)
  const ref = inherited ?? 'auto'
  const availability = await shellAvailability(d.shells, ref)
  if (availability.ok) return { ok: true, ref }
  if (availability.code === 'shell_detection_incomplete') return { ok: false, status: 503, code: availability.code, message: availability.message }
  return { ok: false, status: 400, code: 'shell_unavailable', message: shellUnavailableMessage(d.shells?.cachedLabel(ref) ?? ref) }
}

/** A shell ref parses, a custom path comes only from the host (refused with `hostOnlyMessage` otherwise), and the
 *  shell is available now. Answers the ref in its stored form. */
async function checkShellChoice(c: Context, d: Deps, ref: string, hostOnlyMessage: () => Promise<string>): Promise<ShellChoice> {
  const parsed = parseShellRef(ref)
  if (!parsed.ok) return { ok: false, status: 400, code: 'invalid_input', message: parsed.message }
  if (parsed.ref.kind === 'custom' && !isLocalRequest(c, d)) {
    return { ok: false, status: 403, code: 'host_only', message: await hostOnlyMessage() }
  }
  const availability = await shellAvailability(d.shells, ref)
  if (!availability.ok) return { ok: false, status: shellRefusalStatus(availability.code, 400), code: availability.code, message: availability.message }
  return { ok: true, ref: formatShellRef(parsed.ref) }
}

async function customDefaultRefusal(shells: ShellCatalogPort | undefined): Promise<string> {
  const usable = (await listShellOptions(shells)).map((s) => s.ref).join(', ')
  return `The default shell is a custom path, which can only be used from the computer running TurboLLM. Start the session with "shell" set to one of: ${usable}.`
}

export async function shellAvailability(shells: ShellCatalogPort | undefined, ref: string): Promise<ShellAvailability> {
  if (ref === 'auto') return { ok: true }
  if (!shells) return { ok: false, code: 'shell_unavailable', message: shellNotAvailableMessage(ref) }
  return shells.resolve(ref)
}

export async function listShellOptions(shells: ShellCatalogPort | undefined, opts: { refresh?: boolean } = {}) {
  return shells ? (await shells.list(opts)).shells : [AUTO_OPTION]
}
