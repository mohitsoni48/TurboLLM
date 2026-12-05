// config.code.defaultShell (ADR-491): the shell new Code sessions use when the launchpad picks none. A fresh config
// and any stored value that is not a shell name load as 'auto', the behaviour from before the setting existed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConfigStore, defaultConfig } from './config'
import { tmpDir } from '../test-support/tmp'

function loadWithStoredShell(defaultShell: unknown): string {
  const file = join(tmpDir('tllm-default-shell-'), 'config.json')
  writeFileSync(file, JSON.stringify({ code: { defaultShell } }))
  return ConfigStore.load(file).snapshot().code.defaultShell
}

test('a fresh config defaults to the Automatic shell', () => {
  assert.equal(defaultConfig().code.defaultShell, 'auto')
})

test('a stored shell name loads as written', () => {
  assert.equal(loadWithStoredShell('wsl:Arch'), 'wsl:Arch')
  assert.equal(loadWithStoredShell('msys2:clang64'), 'msys2:clang64')
})

test('a stored value that is not a shell name loads as Automatic', () => {
  for (const stored of ['garbage!', 'msys2:nope', 42, null]) {
    assert.equal(loadWithStoredShell(stored), 'auto', JSON.stringify(stored))
  }
})

test('a config written before the setting existed loads as Automatic', () => {
  const file = join(tmpDir('tllm-default-shell-'), 'config.json')
  writeFileSync(file, JSON.stringify({ code: { defaultAgent: 'pi' } }))
  const code = ConfigStore.load(file).snapshot().code
  assert.equal(code.defaultShell, 'auto')
  assert.equal(code.defaultAgent, 'pi')
})
