// The one environment native engines are launched, probed and checked with (native-env.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nativeEngineEnv } from './native-env'
import { pyEngineEnv } from './manager'

test('nativeEngineEnv: the binary folder goes first on the library path, before any existing value', () => {
  assert.equal(nativeEngineEnv('/e/llama-server', 'linux', {})?.LD_LIBRARY_PATH, '/e')
  assert.equal(nativeEngineEnv('/e/llama-server', 'linux', { LD_LIBRARY_PATH: '/usr/local/cuda/lib64' })?.LD_LIBRARY_PATH, '/e:/usr/local/cuda/lib64')
  // An empty value is not kept: glibc reads a bare trailing ':' as "search the current directory".
  assert.equal(nativeEngineEnv('/e/llama-server', 'linux', { LD_LIBRARY_PATH: '' })?.LD_LIBRARY_PATH, '/e')
  assert.equal(nativeEngineEnv('/e/llama-server', 'linux', {})?.DYLD_LIBRARY_PATH, undefined)
  assert.equal(nativeEngineEnv('/e/llama-server', 'linux', { HOME: '/home/u' })?.HOME, '/home/u', 'the rest of the environment is kept')
})

test('nativeEngineEnv: macOS gets DYLD_LIBRARY_PATH too; Windows inherits the environment unchanged', () => {
  const mac = nativeEngineEnv('/e/llama-server', 'darwin', { DYLD_LIBRARY_PATH: '/opt/lib' })
  assert.equal(mac?.LD_LIBRARY_PATH, '/e')
  assert.equal(mac?.DYLD_LIBRARY_PATH, '/e:/opt/lib')
  assert.equal(nativeEngineEnv('C:\\e\\llama-server.exe', 'win32', {}), undefined)
})

test('the launch uses the same library path as nativeEngineEnv, so probing, launching and ldd cannot drift apart', { skip: process.platform === 'win32' && 'Windows inherits the environment' }, () => {
  const launched = pyEngineEnv('llama-server', '/tmp/tllm-data', '/e/llama-server')
  const shared = nativeEngineEnv('/e/llama-server')
  assert.equal(launched?.LD_LIBRARY_PATH, shared?.LD_LIBRARY_PATH)
  assert.equal(launched?.DYLD_LIBRARY_PATH, shared?.DYLD_LIBRARY_PATH)
})
