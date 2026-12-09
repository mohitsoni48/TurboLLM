import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkCustomShellPathShape,
  formatShellRef,
  isCustomShellRef,
  MSYS2_ENVS,
  osOfPlatform,
  parseShellRef,
  SHELL_REF_MAX,
  shellFamilyByName,
} from './shell-ref'

test('a custom shell ref is one with the custom: prefix, and no other', () => {
  assert.equal(isCustomShellRef('custom:/opt/shells/bash'), true)
  assert.equal(isCustomShellRef('custom:C:\\tools\\bash.exe'), true)
  for (const ref of ['auto', 'posix:/bin/bash', 'wsl:custom', 'git-bash']) assert.equal(isCustomShellRef(ref), false, ref)
})

test('a shell program name maps to its family, and anything else to none', () => {
  for (const name of ['bash', 'sh', 'dash', 'zsh', 'ksh', 'mksh', 'fish']) assert.equal(shellFamilyByName(name), 'posix', name)
  for (const name of ['pwsh', 'powershell']) assert.equal(shellFamilyByName(name), 'powershell', name)
  for (const name of ['python', 'cmd', 'nu']) assert.equal(shellFamilyByName(name), undefined, name)
})

test('a platform maps to the OS a shell option names: Windows, macOS, and Linux for everything else', () => {
  assert.equal(osOfPlatform('win32'), 'Windows')
  assert.equal(osOfPlatform('darwin'), 'macOS')
  assert.equal(osOfPlatform('linux'), 'Linux')
  assert.equal(osOfPlatform('android'), 'Linux')
})

const VALID_REFS = [
  'auto',
  'git-bash',
  ...MSYS2_ENVS.map((env) => `msys2:${env}`),
  'wsl:Arch',
  'wsl:Ubuntu-24.04',
  'wsl:docker-desktop',
  'pwsh',
  'windows-powershell',
  'posix:/bin/zsh',
  'custom:C:\\tools\\bash.exe',
  'custom:/opt/homebrew/bin/fish',
]

function refusalOf(raw: unknown): string {
  const parsed = parseShellRef(raw)
  assert.equal(parsed.ok, false, `expected ${JSON.stringify(raw)} to be refused`)
  return parsed.ok ? '' : parsed.message
}

test('every valid ShellRef form round-trips through parse and format', () => {
  for (const ref of VALID_REFS) {
    const parsed = parseShellRef(ref)
    assert.ok(parsed.ok, `expected ${ref} to parse`)
    assert.equal(formatShellRef(parsed.ref), ref)
  }
})

test('the seven MSYS2 environments are the ones the architecture names', () => {
  assert.deepEqual([...MSYS2_ENVS], ['msys', 'ucrt64', 'clang64', 'clangarm64', 'mingw64', 'mingw32', 'clang32'])
})

test('a WSL ref carries its distro and leaves filtering docker-desktop to detection', () => {
  assert.deepEqual(parseShellRef('wsl:docker-desktop'), { ok: true, ref: { kind: 'wsl', distro: 'docker-desktop' } })
})

test('a WSL distro with a space, an empty one and a 65-character one are refused', () => {
  refusalOf('wsl:a b')
  refusalOf('wsl:')
  refusalOf(`wsl:${'a'.repeat(65)}`)
  assert.ok(parseShellRef(`wsl:${'a'.repeat(64)}`).ok)
})

test('an unknown MSYS2 environment is refused', () => {
  refusalOf('msys2:foo')
})

test('posix and custom refs need an absolute path', () => {
  refusalOf('posix:relative')
  refusalOf('custom:bin\\bash.exe')
  refusalOf('posix:')
})

test('a ref longer than the maximum, a ref with NUL and a non-string are refused', () => {
  const tooLong = `custom:/${'a'.repeat(SHELL_REF_MAX)}`.slice(0, SHELL_REF_MAX + 1)
  assert.equal(tooLong.length, 1025)
  refusalOf(tooLong)
  refusalOf('custom:/bin/ba\0sh')
  refusalOf(42)
  refusalOf(undefined)
  refusalOf(null)
})

test('names that are not in the grammar are refused, cmd included', () => {
  for (const raw of ['', 'bash', 'cmd', 'cmd.exe', 'AUTO', 'git-bash:x', 'pwsh:7', 'powershell']) refusalOf(raw)
})

test('a custom ref keeps the path exactly as given, case included', () => {
  assert.deepEqual(parseShellRef('custom:C:\\Tools\\Bash.EXE'), { ok: true, ref: { kind: 'custom', path: 'C:\\Tools\\Bash.EXE' } })
})

test('a Windows batch file is an unsupported shell', () => {
  const shape = checkCustomShellPathShape('C:\\x\\bash.bat', 'win32')
  assert.equal(shape.ok, false)
  assert.equal(shape.ok ? '' : shape.code, 'unsupported_shell')
  assert.equal(checkCustomShellPathShape('C:\\x\\bash.cmd', 'win32').ok, false)
})

test("System32's bash.exe and wsl.exe point the user at the WSL entry", () => {
  for (const p of ['C:\\Windows\\System32\\bash.exe', 'C:\\WINDOWS\\SysWOW64\\BASH.EXE', 'C:\\Windows\\System32\\wsl.exe']) {
    const shape = checkCustomShellPathShape(p, 'win32')
    assert.equal(shape.ok ? '' : shape.code, 'unsupported_shell', p)
    assert.match(shape.ok ? '' : shape.message, /use the WSL entry/, p)
  }
})

test('fish on Linux is a posix-family shell and pwsh on Windows is PowerShell', () => {
  assert.deepEqual(checkCustomShellPathShape('/usr/bin/fish', 'linux'), { ok: true, family: 'posix' })
  assert.deepEqual(checkCustomShellPathShape('C:\\p\\pwsh.exe', 'win32'), { ok: true, family: 'powershell' })
  assert.deepEqual(checkCustomShellPathShape('C:\\Git\\bin\\Bash.EXE', 'win32'), { ok: true, family: 'posix' })
})

test('a shell outside the allow-list is unsupported', () => {
  for (const [p, platform] of [['/bin/python', 'linux'], ['C:\\x\\python.exe', 'win32'], ['C:\\x\\cmd.exe', 'win32'], ['/usr/bin/node', 'darwin']] as const) {
    const shape = checkCustomShellPathShape(p, platform)
    assert.equal(shape.ok ? '' : shape.code, 'unsupported_shell', p)
  }
})

test('a Windows shell without .exe is unsupported', () => {
  const shape = checkCustomShellPathShape('C:\\x\\bash', 'win32')
  assert.equal(shape.ok ? '' : shape.code, 'unsupported_shell')
})

test('a path that is not absolute for the platform is refused as not absolute', () => {
  for (const [p, platform] of [['bin/bash', 'linux'], ['C:\\x\\bash.exe', 'linux'], ['/usr/bin/bash.exe', 'win32'], ['bash.exe', 'win32']] as const) {
    const shape = checkCustomShellPathShape(p, platform)
    assert.equal(shape.ok ? '' : shape.code, 'not_absolute', `${p} on ${platform}`)
  }
})

test('a path over 1024 characters or with NUL is refused', () => {
  assert.equal(checkCustomShellPathShape(`/${'a'.repeat(1020)}/bash`, 'linux').ok, false)
  assert.equal(checkCustomShellPathShape('/bin/ba\0sh', 'linux').ok, false)
})
