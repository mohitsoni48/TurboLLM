import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { access, chmod, mkdir, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../../test-support/tmp'
import { validateCustomShellPath } from './custom-path'
import type { DetectIO } from './types'

const IS_WINDOWS = process.platform === 'win32'
const SHELL_FILE = IS_WINDOWS ? 'bash.exe' : 'bash'

function realFsIO(): DetectIO {
  return {
    platform: process.platform,
    env: {},
    exists: async () => false,
    stat: (p) => stat(p).catch(() => null),
    readFile: async () => null,
    access: (p) =>
      access(p, constants.X_OK).then(
        () => true,
        () => false,
      ),
    realpath: (p) => realpath(p).catch(() => null),
    regQuery: async () => ({ stdout: null, timedOut: false }),
    resolveExecutable: () => null,
    now: () => 0,
  }
}

function fakeWindowsIO(files: string[]): DetectIO {
  const present = new Set(files)
  return {
    ...realFsIO(),
    platform: 'win32',
    stat: async (p) => (present.has(p) ? { isFile: () => true, isDirectory: () => false } : null),
    access: async () => true,
    realpath: async (p) => (present.has(p) ? p : null),
  }
}

async function shellFileIn(dir: string, mode = 0o755): Promise<string> {
  const file = path.join(dir, SHELL_FILE)
  await writeFile(file, '#!/bin/sh\n')
  await chmod(file, mode)
  return file
}

test('a relative path is refused as not absolute', async () => {
  const result = await validateCustomShellPath('tools/bash', realFsIO())
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.code, 'not_absolute')
})

test('a path that does not exist is refused as not found', async () => {
  const missing = path.join(tmpDir('custom-shell-'), SHELL_FILE)
  const result = await validateCustomShellPath(missing, realFsIO())
  assert.equal(!result.ok && result.code, 'not_found')
})

test('a folder is refused as not a file', async () => {
  const folder = path.join(tmpDir('custom-shell-'), SHELL_FILE)
  await mkdir(folder)
  const result = await validateCustomShellPath(folder, realFsIO())
  assert.equal(!result.ok && result.code, 'not_a_file')
})

test('a file without execute permission is refused as not executable', { skip: IS_WINDOWS }, async () => {
  const file = await shellFileIn(tmpDir('custom-shell-'), 0o644)
  const result = await validateCustomShellPath(file, realFsIO())
  assert.equal(!result.ok && result.code, 'not_executable')
})

test('a .cmd file is refused as an unsupported shell', async () => {
  const result = await validateCustomShellPath('C:\\tools\\bash.cmd', fakeWindowsIO(['C:\\tools\\bash.cmd']))
  assert.equal(!result.ok && result.code, 'unsupported_shell')
})

test('python.exe is refused as an unsupported shell', async () => {
  const result = await validateCustomShellPath('C:\\Python\\python.exe', fakeWindowsIO(['C:\\Python\\python.exe']))
  assert.equal(!result.ok && result.code, 'unsupported_shell')
})

test('a path with surrounding whitespace is refused as given, not trimmed', async () => {
  const file = await shellFileIn(tmpDir('custom-shell-'))
  const result = await validateCustomShellPath(`${file} `, realFsIO())
  assert.equal(result.ok, false)
})

test('a real bash passes as a posix custom shell that keeps the path as given', async () => {
  const file = await shellFileIn(tmpDir('custom-shell-'))
  const result = await validateCustomShellPath(file, realFsIO())
  assert.ok(result.ok)
  assert.deepEqual(
    { ref: result.option.ref, label: result.option.label, family: result.option.family, program: result.option.program },
    { ref: `custom:${file}`, label: `${SHELL_FILE} (custom)`, family: 'posix', program: file },
  )
  assert.equal(result.option.detail, await realpath(file))
})

test('pwsh.exe passes as a powershell custom shell on Windows', async () => {
  const file = 'D:\\tools\\PowerShell\\pwsh.exe'
  const result = await validateCustomShellPath(file, fakeWindowsIO([file]))
  assert.ok(result.ok)
  assert.equal(result.option.family, 'powershell')
  assert.equal(result.option.os, 'Windows')
})

test('a bash under an MSYS2 root is still a posix custom shell', async () => {
  const file = 'D:\\msys64\\usr\\bin\\bash.exe'
  const result = await validateCustomShellPath(file, fakeWindowsIO([file]))
  assert.ok(result.ok)
  assert.equal(result.option.family, 'posix')
})
