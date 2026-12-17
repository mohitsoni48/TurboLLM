import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getShellConfig } from '@earendil-works/pi-coding-agent'
import { TIE_GATE } from './gates'
import { AUTO_LAUNCH } from './launch-auto'

const CWD = process.cwd()

test('Automatic is the auto family, with no description and no kill hooks', () => {
  assert.equal(AUTO_LAUNCH.ref, 'auto')
  assert.equal(AUTO_LAUNCH.family, 'auto')
  assert.equal(AUTO_LAUNCH.describe, null)
  assert.equal(AUTO_LAUNCH.onKill, undefined)
  assert.equal(AUTO_LAUNCH.afterExit, undefined)
})

test('ungated, Automatic spawns pi\'s shell with the command as its last argument and no stdin payload', () => {
  const cfg = getShellConfig()
  const built = AUTO_LAUNCH.build('echo hi', CWD, false, 'code-session:test')
  if (cfg.commandTransport === 'stdin') {
    assert.deepEqual(built, { program: cfg.shell, args: cfg.args, stdinPayload: 'echo hi', spawnCwd: CWD })
    return
  }
  assert.deepEqual(built, { program: cfg.shell, args: [...cfg.args, 'echo hi'], stdinPayload: undefined, spawnCwd: CWD })
})

test('gated, Automatic puts the tie gate before the command and writes one newline once tied', () => {
  const cfg = getShellConfig()
  const built = AUTO_LAUNCH.build('echo hi', CWD, true, 'code-session:test')
  if (cfg.commandTransport === 'stdin') {
    assert.deepEqual(built, { program: cfg.shell, args: cfg.args, stdinPayload: 'echo hi', spawnCwd: CWD })
    return
  }
  assert.deepEqual(built, { program: cfg.shell, args: [...cfg.args, `${TIE_GATE}echo hi`], stdinPayload: '\n', spawnCwd: CWD })
})

test('Automatic sets no environment and no kill token', () => {
  const built = AUTO_LAUNCH.build('echo hi', CWD, true, 'code-session:test')
  assert.equal(built.env, undefined)
  assert.equal(built.killToken, undefined)
})

test('Automatic hands its args a fresh array, so a caller cannot change pi\'s config through it', () => {
  const built = AUTO_LAUNCH.build('echo hi', CWD, false, 'code-session:test')
  assert.notEqual(built.args, getShellConfig().args)
})
