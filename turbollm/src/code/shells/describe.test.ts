import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBashTool } from '@earendil-works/pi-coding-agent'
import { tmpDir } from '../../test-support/tmp'
import { describeBashTool, FILE_TOOLS_SENTENCE, toWslLinuxPath, withShellDescription } from './describe'
import { AUTO_LAUNCH } from './launch-auto'
import type { ShellLaunchSpec } from './types'

const REPO = 'D:\\work\\repo'
const PI_TAIL =
  'Output is truncated to last 2000 lines or 50KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.'
const PI_DESCRIPTION = `Execute a bash command in the current working directory. Returns stdout and stderr. ${PI_TAIL}`
const LONG_BUILDS = 'Long builds are fine: omit timeout or set it generously, and do not re-run a command just because it is slow.'

function spec(ref: string, family: ShellLaunchSpec['family'], describe: ShellLaunchSpec['describe']): ShellLaunchSpec {
  return { ref, family, describe, build: () => ({ program: 'x', args: [], spawnCwd: REPO }) }
}

const WSL = spec('wsl:Arch', 'wsl', { label: 'WSL: Arch', os: 'Linux', pathStyle: 'linux' })
const MSYS = spec('msys2:clang64', 'msys', {
  label: 'MSYS2 CLANG64',
  os: 'Windows',
  pathStyle: 'posix-msys',
  note: 'The CLANG64 toolchain is on PATH.',
})
const PWSH = spec('pwsh', 'powershell', { label: 'PowerShell 7', os: 'Windows', pathStyle: 'windows' })
const MAC_PWSH = spec('posix:/usr/local/bin/pwsh', 'powershell', { label: 'PowerShell 7', os: 'macOS', pathStyle: 'linux' })
const GIT_BASH = spec('git-bash', 'posix', { label: 'Git Bash', os: 'Windows', pathStyle: 'posix-msys' })
const LINUX_FISH = spec('posix:/usr/bin/fish', 'posix', {
  label: 'fish (/usr/bin/fish)',
  os: 'Linux',
  pathStyle: 'linux',
  note: 'not POSIX: fish syntax',
})
const MAC_ZSH = spec('posix:/bin/zsh', 'posix', { label: 'zsh (/bin/zsh)', os: 'macOS', pathStyle: 'linux' })

function realBashTool() {
  return createBashTool(tmpDir('describe-'), {})
}

function descriptionOf(schema: object): unknown {
  return Reflect.get(schema, 'description')
}

/** TypeBox marks its schemas with keys that are not enumerable, which an object spread would drop. */
function assertKeepsEveryKey(original: object, copy: object): void {
  for (const key of Reflect.ownKeys(original)) {
    assert.ok(Reflect.ownKeys(copy).includes(key), String(key))
    const wasEnumerable = Object.getOwnPropertyDescriptor(original, key)?.enumerable
    assert.equal(Object.getOwnPropertyDescriptor(copy, key)?.enumerable, wasEnumerable, String(key))
  }
}

test('an Automatic session keeps pi\'s bash tool exactly as it is', () => {
  const tool = realBashTool()
  const described = withShellDescription(tool, AUTO_LAUNCH, REPO)
  assert.equal(described.description, tool.description)
  assert.equal(described.name, 'bash')
  assert.equal(described.parameters, tool.parameters)
  assert.equal(describeBashTool(AUTO_LAUNCH, REPO, tool.description), null)
})

test('a WSL session is told it runs on Linux, where the repository is, and never to call wsl.exe', () => {
  assert.equal(
    describeBashTool(WSL, REPO, PI_DESCRIPTION),
    `Execute a command in WSL (Arch) with bash. It runs on Linux: use Linux paths in commands. This repository is at /mnt/d/work/repo. You are already inside Linux. Never call wsl.exe, powershell or cmd. ${FILE_TOOLS_SENTENCE} ${LONG_BUILDS} ${PI_TAIL}`,
  )
})

test('an MSYS2 session is told its environment, MSYS paths and the toolchain on PATH', () => {
  assert.equal(
    describeBashTool(MSYS, REPO, PI_DESCRIPTION),
    `Execute a command in MSYS2 CLANG64 bash on Windows. Paths in commands look like /d/repo. The CLANG64 toolchain is on PATH. ${FILE_TOOLS_SENTENCE} ${LONG_BUILDS} ${PI_TAIL}`,
  )
})

test('a PowerShell session is told to use PowerShell syntax and Windows paths', () => {
  assert.equal(
    describeBashTool(PWSH, REPO, PI_DESCRIPTION),
    `Execute a PowerShell 7 command on Windows. Use PowerShell syntax, not bash, even though this tool is named bash. Paths look like D:\\repo. ${FILE_TOOLS_SENTENCE} ${LONG_BUILDS} ${PI_TAIL}`,
  )
})

test('pwsh on macOS is described on macOS with POSIX paths, never Windows ones', () => {
  const description = describeBashTool(MAC_PWSH, '/Users/you/repo', PI_DESCRIPTION) ?? ''
  assert.ok(description.startsWith('Execute a PowerShell 7 command on macOS. Use PowerShell syntax, not bash,'), description)
  assert.ok(description.includes('Paths look like /home/you/repo.'), description)
  assert.ok(!description.includes('Windows'), description)
  assert.ok(!description.includes('D:\\'), description)
})

test('a POSIX shell on Windows is told POSIX syntax and MSYS-style paths', () => {
  assert.equal(
    describeBashTool(GIT_BASH, REPO, PI_DESCRIPTION),
    `Execute a command in Git Bash on Windows (POSIX syntax, paths like /d/repo in commands). ${FILE_TOOLS_SENTENCE} ${LONG_BUILDS} ${PI_TAIL}`,
  )
})

test('a POSIX shell on Linux or macOS is named by its program, with its note', () => {
  assert.equal(
    describeBashTool(LINUX_FISH, REPO, PI_DESCRIPTION),
    `Execute a command in fish on Linux. not POSIX: fish syntax ${FILE_TOOLS_SENTENCE} ${LONG_BUILDS} ${PI_TAIL}`,
  )
  assert.equal(
    describeBashTool(MAC_ZSH, REPO, PI_DESCRIPTION),
    `Execute a command in zsh on macOS. ${FILE_TOOLS_SENTENCE} ${LONG_BUILDS} ${PI_TAIL}`,
  )
})

test('every chosen-shell description ends with pi\'s own truncation text, taken from the real tool', () => {
  const tool = realBashTool()
  const tail = tool.description.slice(tool.description.indexOf('Output is truncated'))
  for (const chosen of [WSL, MSYS, PWSH, GIT_BASH, LINUX_FISH, MAC_ZSH]) {
    const text = describeBashTool(chosen, REPO, tool.description) ?? ''
    assert.ok(text.endsWith(tail), chosen.ref)
    assert.ok(text.includes(FILE_TOOLS_SENTENCE), chosen.ref)
  }
})

test('without pi\'s truncation sentence the description is left to pi', () => {
  assert.equal(describeBashTool(WSL, REPO, 'Execute a bash command.'), null)
  const tool = { name: 'bash', description: 'Execute a bash command.' }
  assert.equal(withShellDescription(tool, WSL, REPO).description, 'Execute a bash command.')
})

test('the file-tools sentence tells the model the file tools take repository-relative paths', () => {
  assert.equal(
    FILE_TOOLS_SENTENCE,
    'Paths in commands are for this shell only: the read, edit, write, grep, find and ls tools take paths relative to the repository root (for example src/main.c), never /mnt/..., /d/... or C:\\... paths.',
  )
})

test('a chosen shell changes the description but keeps the name and does not touch the original tool', () => {
  const tool = realBashTool()
  const before = tool.description
  const described = withShellDescription(tool, WSL, REPO)
  assert.equal(described.name, 'bash')
  assert.notEqual(described.description, before)
  assert.equal(tool.description, before)
  assert.equal(described.execute, tool.execute)
})

test('for PowerShell the command parameter is described as a PowerShell command, keeping every schema key', () => {
  const tool = realBashTool()
  const originalCommand = tool.parameters.properties.command
  const originalText = descriptionOf(originalCommand)
  const described = withShellDescription(tool, PWSH, REPO)
  const command = described.parameters.properties.command
  assert.equal(descriptionOf(command), 'PowerShell command to execute')
  assertKeepsEveryKey(originalCommand, command)
  assertKeepsEveryKey(tool.parameters, described.parameters)
  assert.equal(descriptionOf(originalCommand), originalText)
  assert.equal(described.parameters.properties.timeout, tool.parameters.properties.timeout)
  assert.deepEqual(described.parameters.required, tool.parameters.required)
})

test('for every other shell the parameters are the very same object', () => {
  const tool = realBashTool()
  for (const chosen of [WSL, MSYS, GIT_BASH, LINUX_FISH, AUTO_LAUNCH]) {
    assert.equal(withShellDescription(tool, chosen, REPO).parameters, tool.parameters, chosen.ref)
  }
})

test('Windows drive paths become /mnt paths with the drive lowercased', () => {
  assert.equal(toWslLinuxPath('D:\\x\\y'), '/mnt/d/x/y')
  assert.equal(toWslLinuxPath('c:\\'), '/mnt/c')
})

test('paths inside a WSL distro\'s share become their Linux path', () => {
  assert.equal(toWslLinuxPath('\\\\wsl.localhost\\Arch\\p\\q'), '/p/q')
  assert.equal(toWslLinuxPath('\\\\wsl$\\Ubuntu\\home\\me\\repo'), '/home/me/repo')
})

test('any other path only has its backslashes turned into slashes', () => {
  assert.equal(toWslLinuxPath('\\\\server\\share\\repo'), '//server/share/repo')
  assert.equal(toWslLinuxPath('/already/linux'), '/already/linux')
})
