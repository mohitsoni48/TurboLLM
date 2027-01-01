// characterisation: flow:gpgs-reverse-gate (gpu-guard-split GPGS-C-007.1 to GPGS-C-007.6). The guard's pre-start
// check asks ComfyUI to free its memory once, through the HTTP collaborator, and the load goes on whatever the answer.
// Every case of `gpgs_reverse_gate.json` on the guard rig, then the platform client against a closed local port and a
// local socket that never answers.
import assert from 'node:assert/strict'
import { createServer, type Server, type Socket } from 'node:net'
import { test } from 'node:test'
import { freePort } from '../test-support/stand-in-engine'
import type { HttpAnswer } from './test/test-support/guard-doubles'
import { GuardRig, loadVectors, rigInput } from './test/test-support/guard-rig'
import { settle } from './test/test-support/manual-clock'

interface ReverseGateCase {
  id: string
  note: string
  input: {
    settings: { enabled: boolean; reverse_gate: boolean; address: string }
    claimed: boolean
    checks?: number
    answer: HttpAnswer
    acquire_during_request?: boolean
  }
  expect: {
    requests: Array<{ method: string; url: string; content_type: string; body: unknown; timeout_ms: number }>
    warnings: number
    outcome: string
  }
}

const CASES = loadVectors<ReverseGateCase>('gpgs_reverse_gate')

/** Every pre-start check that started together ends the same way: the load goes on, or it is refused. */
async function outcomeOf(checks: Array<Promise<void>>): Promise<string> {
  const settled = await Promise.allSettled(checks)
  const outcomes = new Set(settled.map((result) => (result.status === 'fulfilled' ? 'load goes on' : `refused: ${(result.reason as Error).message}`)))
  assert.equal(outcomes.size, 1, `the checks that started together ended alike: ${[...outcomes].join(' / ')}`)
  return [...outcomes][0]
}

for (const gate of CASES) {
  const criteria = (gate.note.match(/GPGS-C-\d{3}\.\d+/g) ?? []).join(' ')
  test(`${criteria} characterisation reverse gate ${gate.id}: ${gate.note}`, async (t) => {
    const rig = await GuardRig.build(t, { ...rigInput(), engine: { state: 'stopped', opts: null } })
    rig.settings.gate = gate.input.settings.enabled
    rig.settings.reverseGate = gate.input.settings.reverse_gate
    rig.settings.url = gate.input.settings.address
    rig.http.freeAnswer = gate.input.answer
    if (gate.input.claimed) await rig.acquire('queue')
    const answer = gate.input.acquire_during_request ? rig.http.holdNextAnswer() : null
    const checks = Array.from({ length: gate.input.checks ?? 1 }, () => rig.guard.freeComfyUIBeforeLoad())
    if (answer) {
      await settle()
      rig.fire(rig.acquire('gateNode'))
      await settle()
      answer.release()
    }
    const outcome = await outcomeOf(checks)
    const requests = rig.http.requests.map((request) => ({
      method: request.method,
      url: request.url,
      content_type: request.contentType,
      body: request.body,
      timeout_ms: request.timeoutMs,
    }))
    assert.deepEqual(requests, gate.expect.requests)
    assert.equal(rig.warnings().length, gate.expect.warnings, `warnings: ${rig.warnings().join(' | ')}`)
    assert.equal(outcome, gate.expect.outcome)
    if (gate.input.answer.startsWith('status:') && gate.expect.warnings === 1) {
      assert.match(rig.warnings()[0], new RegExp(gate.input.answer.slice('status:'.length)), 'GPGS-C-007.4: the warning carries the status')
    }
  })
}

/** A local socket that accepts every connection and never answers. */
async function silentServer(t: { after: (fn: () => unknown) => void }): Promise<number> {
  const sockets: Socket[] = []
  const server: Server = createServer((socket) => sockets.push(socket))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('the silent server has no port')
  return address.port
}

/** The rig with the platform client as its HTTP collaborator and the deadline left to the platform. */
async function rigWithPlatformClient(t: Parameters<typeof GuardRig.build>[0], url: string): Promise<GuardRig> {
  const rig = await GuardRig.build(t, { ...rigInput(), engine: { state: 'stopped', opts: null } }, { platformClient: true })
  rig.settings.reverseGate = true
  rig.settings.url = url
  return rig
}

test('GPGS-C-007.5 characterisation reverse gate: the platform client refused by a closed local port is silent and the load goes on', async (t) => {
  const port = await freePort()
  const rig = await rigWithPlatformClient(t, `http://127.0.0.1:${port}`)
  await assert.doesNotReject(rig.guard.freeComfyUIBeforeLoad())
  assert.equal(rig.http.requests.length, 1, 'the request was made')
  assert.equal(rig.warnings().length, 0)
})

test('GPGS-C-007.1 GPGS-C-007.5 characterisation reverse gate: a silent local socket ends at the 10 000 ms deadline with one warning, and the load goes on', async (t) => {
  const port = await silentServer(t)
  const rig = await rigWithPlatformClient(t, `http://127.0.0.1:${port}`)
  const started = performance.now()
  await assert.doesNotReject(rig.guard.freeComfyUIBeforeLoad())
  const elapsed = performance.now() - started
  assert.ok(elapsed >= 9_900 && elapsed < 15_000, `ended after ${Math.round(elapsed)} ms`)
  assert.equal(rig.warnings().length, 1)
})
