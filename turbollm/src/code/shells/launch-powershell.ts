import type { BuiltCommand, ResolvedShell, ShellLaunchSpec } from './types'

const PRELUDE = "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "
const PS_GATE = '$null=[Console]::In.ReadLine(); '
/** The command runs inside `& { … }` with its error stream merged into the pipeline, so every error is written to stderr
 *  here as plain text. Left to PowerShell, a non-interactive Windows PowerShell 5.1 writes its error stream as
 *  `#< CLIXML <Objs …>` XML, which reached the model as escaped markup, with the error position pointing into this
 *  wrapper rather than the command. A cmdlet's error reads `Get-Item : Cannot find path …`; a native program's stderr
 *  line is passed through as written and does not by itself fail the command (git, for one, writes progress there).
 *  Output is turned into text in the pipeline (`Out-String -Stream`): left to the host's deferred table formatting,
 *  Windows PowerShell 5.1 printed only blank lines for objects (`Get-Item … | Select-Object Name`) before the exit. */
const WRAP_HEAD = '$__tllmFailed = $false\ntry {\n& {\n'
/** On its own line, so a trailing `#` comment in the command cannot swallow the brace. A terminating error (a `throw`,
 *  or `-ErrorAction Stop`) is caught and written the same way. The exit code follows the command's last statement, as
 *  a shell's does: 0 when it succeeded (`cmd /c exit 2; Write-Output ok` is 0: `$LASTEXITCODE` from an earlier native
 *  program is stale by then), else the native program's code when it failed, else 1 for a cmdlet's error. */
const WRAP_TAIL =
  '\n$global:__tllmOk = $?\n} 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { if ("$($_.FullyQualifiedErrorId)" -notlike \'NativeCommandError*\') { $__tllmFailed = $true; $__tllmCmd = $_.InvocationInfo.MyCommand.Name; if ($__tllmCmd) { [Console]::Error.WriteLine("$__tllmCmd : $_") } else { [Console]::Error.WriteLine("$_") } } else { [Console]::Error.WriteLine("$_") } } else { $_ } } | Out-String -Stream\n' +
  '} catch { [Console]::Error.WriteLine("$_"); exit 1 }\n' +
  'if ($global:__tllmOk) { exit 0 }\n' +
  'if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n' +
  'if ($__tllmFailed) { exit 1 }\nexit 0'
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
  const script = `${PRELUDE}${gate ? PS_GATE : ''}${WRAP_HEAD}${command}${WRAP_TAIL}`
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
