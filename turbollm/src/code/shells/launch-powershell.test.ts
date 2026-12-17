import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { createPowerShellLaunchSpec, encodePowerShellCommand } from './launch-powershell'
import type { ResolvedShell } from './types'

const PRELUDE = "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "
const PS_GATE = '$null=[Console]::In.ReadLine(); '
const WRAP_HEAD = '$__tllmFailed = $false\ntry {\n& {\n'
const WRAP_TAIL =
  '\n$global:__tllmOk = $?\n} 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { if ("$($_.FullyQualifiedErrorId)" -notlike \'NativeCommandError*\') { $__tllmFailed = $true; $__tllmCmd = $_.InvocationInfo.MyCommand.Name; if ($__tllmCmd) { [Console]::Error.WriteLine("$__tllmCmd : $_") } else { [Console]::Error.WriteLine("$_") } } else { [Console]::Error.WriteLine("$_") } } else { $_ } } | Out-String -Stream\n' +
  '} catch { [Console]::Error.WriteLine("$_"); exit 1 }\n' +
  'if ($global:__tllmOk) { exit 0 }\n' +
  'if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n' +
  'if ($__tllmFailed) { exit 1 }\nexit 0'
const TOO_LONG =
  'This command is too long for PowerShell (over 32,000 characters once encoded). Split it up or write it to a script file first.'

const PWSH: ResolvedShell = {
  ref: 'pwsh',
  label: 'PowerShell 7',
  family: 'powershell',
  os: 'Windows',
  program: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
  powershellMajor: 7,
}
const WINDOWS_POWERSHELL_PATH = path.win32.join(
  process.env.SystemRoot ?? '',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)
const WINDOWS_POWERSHELL: ResolvedShell = {
  ref: 'windows-powershell',
  label: 'Windows PowerShell 5.1',
  family: 'powershell',
  os: 'Windows',
  program: WINDOWS_POWERSHELL_PATH,
  powershellMajor: 5,
}

const MAC_PWSH: ResolvedShell = {
  ref: 'posix:/usr/local/bin/pwsh',
  label: 'pwsh (/usr/local/bin/pwsh)',
  family: 'powershell',
  os: 'macOS',
  program: '/usr/local/bin/pwsh',
}

test('pwsh on macOS is described as running on macOS with Linux-style paths', () => {
  const { describe } = createPowerShellLaunchSpec(MAC_PWSH)
  assert.equal(describe?.os, 'macOS')
  assert.equal(describe?.pathStyle, 'linux')
})

test('PowerShell on Windows keeps Windows paths in its description', () => {
  const { describe } = createPowerShellLaunchSpec(PWSH)
  assert.equal(describe?.os, 'Windows')
  assert.equal(describe?.pathStyle, 'windows')
})

function decode(encoded: string): string {
  return Buffer.from(encoded, 'base64').toString('utf16le')
}

test('ungated, the script is the prelude, then the command inside the plain-text error wrapper, on its own lines', () => {
  assert.equal(decode(encodePowerShellCommand('Get-ChildItem', false)), `${PRELUDE}${WRAP_HEAD}Get-ChildItem${WRAP_TAIL}`)
})

test('gated, the script waits for one line on stdin before the command', () => {
  assert.equal(decode(encodePowerShellCommand('Get-ChildItem', true)), `${PRELUDE}${PS_GATE}${WRAP_HEAD}Get-ChildItem${WRAP_TAIL}`)
})

test('quotes, dollars, backticks and newlines in the command survive unchanged', () => {
  const command = 'Write-Output "a \'b\' $env:PATH `n"\nGet-Date # trailing comment'
  assert.equal(decode(encodePowerShellCommand(command, false)), `${PRELUDE}${WRAP_HEAD}${command}${WRAP_TAIL}`)
})

test('the spec runs the encoded script with no profile, no logo and no prompts', () => {
  const built = createPowerShellLaunchSpec(PWSH).build('Get-ChildItem', 'D:\\repo', false, 'code-session:test')
  assert.deepEqual(built, {
    program: PWSH.program,
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand('Get-ChildItem', false)],
    stdinPayload: undefined,
    spawnCwd: 'D:\\repo',
  })
})

test('gated, the spec writes one newline to stdin once tied', () => {
  const built = createPowerShellLaunchSpec(PWSH).build('Get-ChildItem', 'D:\\repo', true, 'code-session:test')
  assert.equal(built.stdinPayload, '\n')
  assert.equal(built.args.at(-1), encodePowerShellCommand('Get-ChildItem', true))
})

test('the execution policy is never overridden', () => {
  const built = createPowerShellLaunchSpec(PWSH).build('Get-ChildItem', 'D:\\repo', true, 'code-session:test')
  assert.ok(!built.args.some((arg) => arg.toLowerCase() === '-executionpolicy'))
})

test('a command too long for the Windows command line is refused, not truncated', () => {
  const spec = createPowerShellLaunchSpec(PWSH)
  assert.throws(() => spec.build('x'.repeat(12_000), 'D:\\repo', false, 'code-session:test'), { message: TOO_LONG })
  assert.doesNotThrow(() => spec.build('x'.repeat(11_000), 'D:\\repo', false, 'code-session:test'))
})

test('the spec carries the ref and the powershell family, with no kill hooks', () => {
  const spec = createPowerShellLaunchSpec(PWSH)
  assert.equal(spec.ref, 'pwsh')
  assert.equal(spec.family, 'powershell')
  assert.equal(spec.onKill, undefined)
  assert.equal(spec.afterExit, undefined)
})

test('the description names the PowerShell version and Windows paths', () => {
  assert.deepEqual(createPowerShellLaunchSpec(PWSH).describe, { label: 'PowerShell 7', os: 'Windows', pathStyle: 'windows' })
  assert.deepEqual(createPowerShellLaunchSpec(WINDOWS_POWERSHELL).describe, {
    label: 'Windows PowerShell 5.1',
    os: 'Windows',
    pathStyle: 'windows',
  })
})

function runWindowsPowerShell(command: string) {
  const built = createPowerShellLaunchSpec(WINDOWS_POWERSHELL).build(command, process.cwd(), false, 'code-session:test')
  return spawnSync(built.program, built.args, { cwd: built.spawnCwd, encoding: 'utf8', timeout: 30_000, windowsHide: true })
}

const onWindows = { skip: process.platform !== 'win32' }

test('Windows PowerShell really runs the command and passes its exit code back', onWindows, () => {
  const run = runWindowsPowerShell('Write-Output hi; cmd /c exit 3')
  assert.equal(run.stdout.trim(), 'hi')
  assert.equal(run.status, 3)
})

test('a failing cmdlet in Windows PowerShell 5.1 reports plain text on stderr, never CLIXML, and exits 1', onWindows, () => {
  const run = runWindowsPowerShell('Write-Output before; Get-Item C:/nope-xyz-turbollm')
  assert.doesNotMatch(run.stderr, /CLIXML|<Objs/)
  assert.match(run.stderr, /^Get-Item : Cannot find path/m)
  assert.doesNotMatch(run.stderr, /\$__tllm|ReadLine|At line:/, 'no wrapper code or position in the error')
  assert.equal(run.stdout.trim(), 'before')
  assert.equal(run.status, 1)
})

test('the exit code follows the last statement: a native failure earlier in the command is stale by its end', onWindows, () => {
  const run = runWindowsPowerShell('cmd /c exit 2; Write-Output ok')
  assert.equal(run.stdout.trim(), 'ok')
  assert.equal(run.status, 0)
})

test('a thrown error in Windows PowerShell 5.1 is plain text on stderr and exits 1', onWindows, () => {
  const run = runWindowsPowerShell('throw "boom"; Write-Output notreached')
  assert.doesNotMatch(run.stderr, /CLIXML|<Objs/)
  assert.equal(run.stderr.trim(), 'boom')
  assert.equal(run.stdout.trim(), '')
  assert.equal(run.status, 1)
})

test('a native program writing to stderr and exiting 0 does not fail the command', onWindows, () => {
  const run = runWindowsPowerShell('cmd /c "echo progress 1>&2"; Write-Output done')
  assert.doesNotMatch(run.stderr, /CLIXML|<Objs/)
  assert.match(run.stderr, /progress/)
  assert.equal(run.stdout.trim(), 'done')
  assert.equal(run.status, 0)
})

test('formatted objects still reach stdout through the wrapper', onWindows, () => {
  const run = runWindowsPowerShell('Get-Item $env:SystemRoot | Select-Object Name, Mode')
  assert.match(run.stdout, /Name/)
  assert.match(run.stdout, /Windows/i)
  assert.equal(run.status, 0)
})
