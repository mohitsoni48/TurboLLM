import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { createPowerShellLaunchSpec, encodePowerShellCommand } from './launch-powershell'
import type { ResolvedShell } from './types'

const PRELUDE = "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "
const PS_GATE = '$null=[Console]::In.ReadLine(); '
const EXIT_TAIL = '\nif ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }'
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

test('ungated, the script is the prelude, the command, then the exit-code tail on its own line', () => {
  assert.equal(decode(encodePowerShellCommand('Get-ChildItem', false)), `${PRELUDE}Get-ChildItem${EXIT_TAIL}`)
})

test('gated, the script waits for one line on stdin before the command', () => {
  assert.equal(decode(encodePowerShellCommand('Get-ChildItem', true)), `${PRELUDE}${PS_GATE}Get-ChildItem${EXIT_TAIL}`)
})

test('quotes, dollars, backticks and newlines in the command survive unchanged', () => {
  const command = 'Write-Output "a \'b\' $env:PATH `n"\nGet-Date # trailing comment'
  assert.equal(decode(encodePowerShellCommand(command, false)), `${PRELUDE}${command}${EXIT_TAIL}`)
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

test('Windows PowerShell really runs the command and passes its exit code back', { skip: process.platform !== 'win32' }, () => {
  const built = createPowerShellLaunchSpec(WINDOWS_POWERSHELL).build('Write-Output hi; cmd /c exit 3', process.cwd(), false, 'code-session:test')
  const run = spawnSync(built.program, built.args, { cwd: built.spawnCwd, encoding: 'utf8', timeout: 20_000, windowsHide: true })
  assert.equal(run.stdout.trim(), 'hi')
  assert.equal(run.status, 3)
})
