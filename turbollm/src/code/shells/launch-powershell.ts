import type { BuiltCommand, ResolvedShell, ShellLaunchSpec } from './types'

const PRELUDE = "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "
const PS_GATE = '$null=[Console]::In.ReadLine(); '
/** On its own line, so a trailing `#` comment in the command cannot swallow it. */
const EXIT_TAIL = '\nif ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }'
/** CreateProcess's command-line limit is 32,767 characters; the margin covers the flags and the quoting. */
const COMMAND_LINE_LIMIT = 32_000
const COMMAND_LINE_MARGIN = 64
const TOO_LONG =
  'This command is too long for PowerShell (over 32,000 characters once encoded). Split it up or write it to a script file first.'
const LABEL_BY_MAJOR = { 5: 'Windows PowerShell 5.1', 7: 'PowerShell 7' } as const

/** PowerShell 7 or Windows PowerShell 5.1. The command goes in as -EncodedCommand, so nothing in it is ever quoted or
 *  parsed by a command line (ADR-313), and the execution policy is left as the user set it. */
export function createPowerShellLaunchSpec(shell: ResolvedShell): ShellLaunchSpec {
  return {
    ref: shell.ref,
    family: 'powershell',
    build: (command, cwd, gate) => buildPowerShellCommand(shell.program, command, cwd, gate),
    describe: {
      label: shell.powershellMajor ? LABEL_BY_MAJOR[shell.powershellMajor] : shell.label,
      os: shell.os,
      pathStyle: shell.os === 'Windows' ? 'windows' : 'linux',
    },
  }
}

/** Base64 of the UTF-16LE script, as -EncodedCommand takes it. The gate waits for the newline written once tied. */
export function encodePowerShellCommand(command: string, gate: boolean): string {
  const script = `${PRELUDE}${gate ? PS_GATE : ''}${command}${EXIT_TAIL}`
  return Buffer.from(script, 'utf16le').toString('base64')
}

function buildPowerShellCommand(program: string, command: string, cwd: string, gate: boolean): BuiltCommand {
  const encoded = encodePowerShellCommand(command, gate)
  if (program.length + encoded.length + COMMAND_LINE_MARGIN > COMMAND_LINE_LIMIT) throw new Error(TOO_LONG)
  return {
    program,
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    stdinPayload: gate ? '\n' : undefined,
    spawnCwd: cwd,
  }
}
