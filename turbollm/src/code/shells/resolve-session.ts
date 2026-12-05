import type { AgentRun } from '../../chat/db'
import { AUTO_LAUNCH, toLaunchSpec } from './launch'
import type { ShellCatalogPort, ShellLaunchSpec } from './types'

/** A session's shell has gone since the session was created. The run manager maps it to the `shell_unavailable`
 *  stream error; there is never a silent fallback to Automatic (architecture §3.6). */
export class ShellUnavailableError extends Error {
  readonly code = 'shell_unavailable' as const
}

export type SessionShellResult =
  | { ok: true; spec: ShellLaunchSpec }
  | { ok: false; code: 'shell_unavailable'; message: string }

/** The launch spec for a session's stored shell, resolved again on every turn (ADR-283: the ref is the snapshot,
 *  the spec is not cached). A missing ref is Automatic, the behaviour before sessions had a shell. */
export async function resolveSessionShell(
  d: { shells?: ShellCatalogPort },
  run: Pick<AgentRun, 'shell'>,
): Promise<SessionShellResult> {
  const ref = run.shell
  if (!ref || ref === 'auto') return { ok: true, spec: AUTO_LAUNCH }
  const resolved = await d.shells?.resolve(ref)
  if (resolved?.ok) return { ok: true, spec: toLaunchSpec(resolved.shell) }
  return { ok: false, code: 'shell_unavailable', message: unavailableMessage(d.shells?.cachedLabel(ref) ?? ref) }
}

function unavailableMessage(shellName: string): string {
  return `This session's shell (${shellName}) is no longer available. Reinstall it, or fork the session or start a new one with another shell.`
}
