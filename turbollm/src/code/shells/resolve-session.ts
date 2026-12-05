import type { AgentRun } from '../../chat/db'
import { AUTO_LAUNCH, toLaunchSpec } from './launch'
import type { ShellCatalogPort, ShellLaunchSpec } from './types'

export type SessionShellRefusal = { code: 'shell_unavailable' | 'shell_detection_incomplete'; message: string }

/** Why a turn could not get its session's shell. The run manager reports it as the stream error of the same code;
 *  there is never a silent fallback to Automatic (architecture §3.6). */
export abstract class SessionShellError extends Error {
  abstract readonly code: SessionShellRefusal['code']
}

/** The session's shell has gone since the session was created. */
export class ShellUnavailableError extends SessionShellError {
  readonly code = 'shell_unavailable' as const
}

/** Shell detection ran out of time, so whether the shell is here is not known yet: retryable. */
export class ShellDetectionIncompleteError extends SessionShellError {
  readonly code = 'shell_detection_incomplete' as const
}

export function sessionShellError(refusal: SessionShellRefusal): SessionShellError {
  if (refusal.code === 'shell_detection_incomplete') return new ShellDetectionIncompleteError(refusal.message)
  return new ShellUnavailableError(refusal.message)
}

export type SessionShellResult = { ok: true; spec: ShellLaunchSpec } | ({ ok: false } & SessionShellRefusal)

/** The launch spec for a session's stored shell, resolved again on every turn (ADR-283: the ref is the snapshot,
 *  the spec is not cached). A missing ref is Automatic, the behaviour before sessions had a shell. A detection that
 *  timed out is passed on as such, never reported as a gone shell. */
export async function resolveSessionShell(
  d: { shells?: ShellCatalogPort },
  run: Pick<AgentRun, 'shell'>,
): Promise<SessionShellResult> {
  const ref = run.shell
  if (!ref || ref === 'auto') return { ok: true, spec: AUTO_LAUNCH }
  const resolved = await d.shells?.resolve(ref)
  if (resolved?.ok) return { ok: true, spec: toLaunchSpec(resolved.shell) }
  if (resolved?.code === 'shell_detection_incomplete') return { ok: false, code: resolved.code, message: resolved.message }
  return { ok: false, code: 'shell_unavailable', message: shellUnavailableMessage(d.shells?.cachedLabel(ref) ?? ref) }
}

/** The one wording for a session whose shell has gone, for its turns and for a fork that would inherit it. Forking is
 *  the way to pick another shell for the same work (BQ-2). */
export function shellUnavailableMessage(shellName: string): string {
  return `This session's shell (${shellName}) is no longer available. Reinstall it, or fork the session and pick another shell for the fork.`
}
