import { releaseTetherScope } from '../../util/tether'
import { releaseWslScope } from './wsl-reaper'

// Light module (plan rule 11): only util/tether and ./wsl-reaper. routines/code-runner.ts imports it, so nothing here
// may reach a launch strategy, robust-bash, code-routes or pi.

/** The tether and WSL scope a Code session's bash commands are held under. */
export function sessionScope(sessionId: string): string {
  return `code-session:${sessionId}`
}

/** Ends what a Code session's commands left running: tethered children, and processes inside WSL distros, which
 *  killing wsl.exe does not reach. The one release for archived, deleted and routine sessions alike. Never rejects. */
export async function releaseSessionProcesses(sessionId: string): Promise<void> {
  const scope = sessionScope(sessionId)
  await warnIfFails(releaseTetherScope(scope), `release ${scope}'s background processes`)
  await warnIfFails(releaseWslScope(scope), `release ${scope}'s WSL processes`)
}

async function warnIfFails(release: Promise<void>, what: string): Promise<void> {
  try {
    await release
  } catch (e) {
    console.warn(`[code] could not ${what}: ${e instanceof Error ? e.message : String(e)}`)
  }
}
