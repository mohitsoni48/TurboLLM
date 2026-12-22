import { TIE_GATE } from './gates'
import type { BuiltCommand, ResolvedShell, ShellLaunchSpec } from './types'

/** Git Bash, an /etc/shells login shell or a custom bash-like shell: the command goes in as `-c`, like Automatic, so
 *  the existing verified kill applies unchanged (ADR-212). No --login: that is Automatic's Git Bash shape too. */
export function createPosixLaunchSpec(shell: ResolvedShell): ShellLaunchSpec {
  return {
    ref: shell.ref,
    family: 'posix',
    build: (command, cwd, gate) => bashLikeCommand(shell.program, '-c', command, cwd, gate),
    describe: {
      label: shell.label,
      os: shell.os,
      pathStyle: shell.os === 'Windows' ? 'posix-msys' : 'linux',
      ...(shell.nonPosix ? { note: 'not POSIX: fish syntax' } : {}),
    },
  }
}

/** A bash-like shell running one command from its argv. On Windows the command waits behind the tie gate until its
 *  job exists, and the newline that opens the gate is written once tied. */
export function bashLikeCommand(program: string, flag: '-c' | '-lc', command: string, cwd: string, gate: boolean): BuiltCommand {
  return {
    program,
    args: [flag, gate ? `${TIE_GATE}${command}` : command],
    stdinPayload: gate ? '\n' : undefined,
    spawnCwd: cwd,
  }
}
