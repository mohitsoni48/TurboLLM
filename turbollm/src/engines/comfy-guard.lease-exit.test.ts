// characterisation: flow:gpgs-lease-process-exit (gpu-guard-split GPGS-C-002.7). A pending lease does not keep the
// daemon process alive on its own: a process that acquires and then idles exits by itself while its 30-minute lease
// is pending; the control, holding a plain 30-minute timer as well, does not, so the method can fail.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const TSX_LOADER = pathToFileURL(require.resolve('tsx')).href
const SCRIPT = join(import.meta.dirname, 'test/test-support/guard-acquire-then-idle.ts')
const EXIT_WITHIN_MS = 5_000

interface Run {
  child: ChildProcess
  acquired: Promise<void>
  exited: Promise<number | null>
}

function runScript(args: string[]): Run {
  const child = spawn(process.execPath, ['--import', TSX_LOADER, SCRIPT, ...args], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString()
  })
  const acquired = new Promise<void>((resolve, reject) => {
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('acquired')) resolve()
    })
    child.once('exit', (code) => reject(new Error(`exited with ${code} before acquiring: ${stderr}`)))
  })
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
  return { child, acquired, exited }
}

/** The exit code within `ms`, or 'still running'. */
async function exitWithin(run: Run, ms: number): Promise<number | null | 'still running'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<'still running'>((resolve) => {
    timer = setTimeout(() => resolve('still running'), ms)
  })
  try {
    return await Promise.race([run.exited, deadline])
  } finally {
    clearTimeout(timer)
  }
}

test('GPGS-C-002.7 characterisation: a process whose only pending work is a lease exits on its own within 5 s', async (t) => {
  const run = runScript([])
  t.after(() => run.child.kill('SIGKILL'))
  await run.acquired
  assert.equal(await exitWithin(run, EXIT_WITHIN_MS), 0)
})

test('GPGS-C-002.7 characterisation control: the same process holding a plain 30-minute timer does not exit within 5 s', async (t) => {
  const run = runScript(['--hold-plain-timer'])
  t.after(() => run.child.kill('SIGKILL'))
  await run.acquired
  assert.equal(await exitWithin(run, EXIT_WITHIN_MS), 'still running')
})
