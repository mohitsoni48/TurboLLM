import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ShellFamily } from '../../contract/code-shells'
import { AUTO_LAUNCH, toLaunchSpec } from './launch'
import type { ResolvedShell } from './types'

function shell(ref: string, family: ShellFamily, extra: Partial<ResolvedShell> = {}): ResolvedShell {
  return { ref, label: ref, family, os: 'Windows', program: 'C:\\x\\shell.exe', ...extra }
}

test('Automatic dispatches to the shared Automatic strategy', () => {
  assert.equal(toLaunchSpec(shell('auto', 'auto', { program: '' })), AUTO_LAUNCH)
})

test('each other family dispatches to its own strategy, keeping the shell ref', () => {
  const cases: ResolvedShell[] = [
    shell('git-bash', 'posix'),
    shell('custom:C:\\tools\\bash.exe', 'posix'),
    shell('msys2:clang64', 'msys', { msysEnv: 'clang64', msysRoot: 'C:\\msys64' }),
    shell('pwsh', 'powershell', { powershellMajor: 7 }),
    shell('wsl:Arch', 'wsl', { distro: 'Arch' }),
  ]
  for (const resolved of cases) {
    const spec = toLaunchSpec(resolved)
    assert.equal(spec.family, resolved.family, resolved.ref)
    assert.equal(spec.ref, resolved.ref)
  }
})

test('a posix shell gets the -c strategy and an MSYS2 one the login -lc strategy', () => {
  assert.equal(toLaunchSpec(shell('git-bash', 'posix')).build('ls', 'D:\\repo', false, 'code-session:test').args[0], '-c')
  const msys = shell('msys2:ucrt64', 'msys', { msysEnv: 'ucrt64', msysRoot: 'C:\\msys64' })
  assert.equal(toLaunchSpec(msys).build('ls', 'D:\\repo', false, 'code-session:test').args[0], '-lc')
})

test('a PowerShell shell gets the encoded-command strategy', () => {
  assert.ok(toLaunchSpec(shell('pwsh', 'powershell')).build('ls', 'D:\\repo', false, 'code-session:test').args.includes('-EncodedCommand'))
})

test('an unknown family is refused rather than run as Automatic', () => {
  const unknown = shell('mystery', 'auto')
  ;(unknown as { family: string }).family = 'cmd'
  assert.throws(() => toLaunchSpec(unknown), /cmd/)
})
