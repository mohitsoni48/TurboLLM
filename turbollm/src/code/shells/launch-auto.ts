import { getShellConfig } from '@earendil-works/pi-coding-agent'
import { TIE_GATE } from './gates'
import type { BuiltCommand, ShellLaunchSpec } from './types'

/** Automatic: today's shell, exactly (R-5). pi's getShellConfig() is asked on every build, never cached here
 *  (architecture divergence table row 3). A shell that takes its command on stdin (legacy WSL bash) gets the command
 *  there; the others get it as their last argument, behind the Windows tie gate when `gate` is set. */
export const AUTO_LAUNCH: ShellLaunchSpec = {
  ref: 'auto',
  family: 'auto',
  build: buildAutomaticCommand,
  describe: null,
}

function buildAutomaticCommand(command: string, cwd: string, gate: boolean): BuiltCommand {
  const cfg = getShellConfig()
  if (cfg.commandTransport === 'stdin') {
    return { program: cfg.shell, args: [...cfg.args], stdinPayload: command, spawnCwd: cwd }
  }
  return {
    program: cfg.shell,
    args: [...cfg.args, gate ? `${TIE_GATE}${command}` : command],
    stdinPayload: gate ? '\n' : undefined,
    spawnCwd: cwd,
  }
}
