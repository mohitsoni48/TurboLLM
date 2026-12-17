import { bashLikeCommand } from './launch-posix'
import type { ResolvedShell, ShellLaunchSpec } from './types'

/** An MSYS2 environment: a login bash (`-lc`) with MSYSTEM picking the toolchain and CHERE_INVOKING keeping the cwd.
 *  MSYS2_PATH_TYPE is left alone so the user's own MSYS2 setting holds. The kill is the same verified one as Git Bash's
 *  (ADR-212). */
export function createMsysLaunchSpec(shell: ResolvedShell): ShellLaunchSpec {
  const environment = environmentOf(shell).toUpperCase()
  return {
    ref: shell.ref,
    family: 'msys',
    build: (command, cwd, gate) => ({
      ...bashLikeCommand(shell.program, '-lc', command, cwd, gate),
      env: { MSYSTEM: environment, CHERE_INVOKING: '1' },
    }),
    describe: {
      label: `MSYS2 ${environment}`,
      os: 'Windows',
      pathStyle: 'posix-msys',
      ...(environment === 'MSYS' ? {} : { note: `The ${environment} toolchain is on PATH.` }),
    },
  }
}

function environmentOf(shell: ResolvedShell): string {
  if (!shell.msysEnv) throw new Error(`The MSYS2 shell "${shell.ref}" has no environment.`)
  return shell.msysEnv
}
