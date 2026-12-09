import type { ShellFamily } from '../../contract/code-shells'
import { AUTO_LAUNCH } from './launch-auto'
import { createMsysLaunchSpec } from './launch-msys'
import { createPosixLaunchSpec } from './launch-posix'
import { createPowerShellLaunchSpec } from './launch-powershell'
import { createWslLaunchSpec } from './launch-wsl'
import type { ResolvedShell, ShellLaunchSpec } from './types'

export { AUTO_LAUNCH } from './launch-auto'

const STRATEGY_BY_FAMILY: Record<ShellFamily, (shell: ResolvedShell) => ShellLaunchSpec> = {
  auto: () => AUTO_LAUNCH,
  posix: createPosixLaunchSpec,
  msys: createMsysLaunchSpec,
  powershell: createPowerShellLaunchSpec,
  wsl: (shell) => createWslLaunchSpec(shell),
}

/** How to run commands in a resolved shell. A family this app does not know is refused, never run as Automatic. */
export function toLaunchSpec(shell: ResolvedShell): ShellLaunchSpec {
  const strategy = Object.hasOwn(STRATEGY_BY_FAMILY, shell.family) ? STRATEGY_BY_FAMILY[shell.family] : undefined
  if (!strategy) throw new Error(`No launch strategy for the shell family "${shell.family}".`)
  return strategy(shell)
}
