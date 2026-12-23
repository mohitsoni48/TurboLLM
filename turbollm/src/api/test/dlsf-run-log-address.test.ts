// contract:dlsf-run-log-address (downloads-safety DLSF-C-030.2 to .5, .7, DLSF-C-106; plan section 5.7): the page
// asks POST /api/v1/bench/log/address with its credential and the daemon answers { url, expires_at }, a token-gated
// GET /api/v1/media-transfer/<token> served without a credential by the gallery's transfer route with the run log
// read's own answer. Every vector of dlsf_run_log_address.json runs on a real daemon whose address clock is the gallery
// boot seam's manual clock. On the baseline build no address is issued, so each test fails at the address request.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IngressCaller, mintLinkToken } from '../../media/test/test-support/store-access'
import { LINK_CAPABILITIES } from '../../link/types'
import { dlsfString, dlsfValue, type RunLogAddressCase, runLogAddressCases } from './test-support/dlsf-spec'
import { FINISHED_RUN_LOG, FINISHED_RUN_LOG_NAME } from './test-support/run-log-fixture'
import { type AddressAnswer, askRunLogAddress, type Caller, readRunLog, RunLogWorld, type Served, TRANSFER_ADDRESS_PATTERN, downloadFrom } from './test-support/run-log-world'

const LIFETIME_MS = dlsfValue('dlsf.address.lifetime_s') * 1000

const VECTOR_CRITERION: Record<string, string> = {
  'ra-001': 'DLSF-C-030.3',
  'ra-002': 'DLSF-C-030.4',
  'ra-003': 'DLSF-C-030.4',
  'ra-004': 'DLSF-C-030.5',
  'ra-005': 'DLSF-C-106',
  'ra-006': 'DLSF-C-030.5',
}

/** The address an accepted caller is issued, failing with the answer when none is. */
function issuedUrl(answer: AddressAnswer, who: string): string {
  assert.equal(answer.status, 200, `${who} is issued a run log address, but the request answered ${answer.status} ${answer.code ?? ''}`)
  assert.ok(answer.url, `${who}'s answer holds an address`)
  return answer.url
}

/** A use's answer in the vector's words: the run log with its name, not found with no body, or what it was. */
function answerOf(served: Served): string {
  if (served.status === 404 && served.bytes.length === 0) return 'not_found'
  const named = served.disposition === `attachment; filename="${FINISHED_RUN_LOG_NAME}"`
  if (served.status === 200 && named && isFinishedRunLog(served.bytes)) return 'file'
  return `${served.status} ${served.disposition ?? 'no disposition'} ${served.bytes.subarray(0, 120).toString('utf8')}`
}

function isFinishedRunLog(bytes: Buffer): boolean {
  try {
    assert.deepEqual(JSON.parse(bytes.toString('utf8')), FINISHED_RUN_LOG)
    return true
  } catch {
    return false
  }
}

async function runVector(world: RunLogWorld, vector: RunLogAddressCase): Promise<string[]> {
  const asker = vector.input.bound_to === 'owner' ? null : world.provisionKey('dlsf-k')
  const remote = asker ? world.ingress(asker.key) : null
  try {
    const issuer: Caller = remote ? (method, path) => remote.response(method, path) : world.owner
    const url = issuedUrl(await askRunLogAddress(issuer), vector.input.bound_to)
    const answers: string[] = []
    let elapsed = vector.input.issued_at
    for (const event of vector.input.events) {
      world.clock.advance(event.at - elapsed)
      elapsed = event.at
      if (event.op === 'get') answers.push(answerOf(await downloadFrom(downloadManager(world, remote), url)))
      if (event.op === 'revoke_key' && asker) await world.revokeKey(asker.keyId)
      if (event.op === 'restart') await world.restart()
    }
    return answers
  } finally {
    remote?.close()
  }
}

/** The browser's download manager: no credential, on the socket the asking browser used. */
function downloadManager(world: RunLogWorld, remote: ReturnType<RunLogWorld['ingress']> | null): Caller {
  return remote ? (method, path) => remote.responseWithoutCredential(method, path) : world.owner
}

for (const vector of runLogAddressCases()) {
  test(`${VECTOR_CRITERION[vector.id]} dlsf_run_log_address/${vector.id}: ${vector.note}`, async (t) => {
    const world = await RunLogWorld.boot(t)
    assert.deepEqual(await runVector(world, vector), vector.expect.answers)
  })
}

test('DLSF-C-030.2 with no run log the run log address request answers 404 no_bench_log with string:dlsf.error.no_bench_log and issues no address', async (t) => {
  const world = await RunLogWorld.boot(t, { runLog: 'none' })

  const answer = await askRunLogAddress(world.owner)

  assert.deepEqual(
    { status: answer.status, code: answer.code, message: answer.message, url: answer.url },
    { status: 404, code: 'no_bench_log', message: dlsfString('dlsf.error.no_bench_log'), url: null },
  )
})

test('DLSF-C-106 a run log address is /api/v1/media-transfer/<token> of at least 32 random bytes, different each time, living value:dlsf.address.lifetime_s', async (t) => {
  const world = await RunLogWorld.boot(t)
  const tokens = new Set<string>()
  for (let ask = 0; ask < 3; ask++) {
    const answer = await askRunLogAddress(world.owner)
    const url = issuedUrl(answer, 'the owner')
    const token = TRANSFER_ADDRESS_PATTERN.exec(url)?.[1]
    assert.ok(token, `the address ${url} is the transfer route with a base64url token of 43 or more characters`)
    tokens.add(token)
    assert.equal(answer.expiresAt, world.clock.now() + LIFETIME_MS, 'it expires value:dlsf.address.lifetime_s after it was given')
  }
  assert.equal(tokens.size, 3, 'every address holds a different token')
})

test('DLSF-C-030.7 a caller the run log read refuses is refused a run log address with the same status and code, and the callers it accepts are issued one', async (t) => {
  const world = await RunLogWorld.boot(t)
  for (const accepted of acceptedCallers(world)) {
    await withCaller(accepted, async (caller) => {
      issuedUrl(await askRunLogAddress(caller), accepted.who)
    })
  }
  for (const refused of await refusedCallers(world)) {
    await withCaller(refused, async (caller) => {
      const read = await readRunLog(caller)
      assert.ok(read.status === 401 || read.status === 403, `${refused.who}: the run log read refuses it today (control), answered ${read.status}`)
      const address = await askRunLogAddress(caller)
      assert.deepEqual({ status: address.status, code: address.code }, read, `${refused.who}: refused with the run log read's status and code`)
      assert.equal(address.url, null, `${refused.who}: no address is issued`)
    })
  }
})

async function withCaller(named: NamedCaller, use: (caller: Caller) => Promise<void>): Promise<void> {
  const { caller, close } = named.open()
  try {
    await use(caller)
  } finally {
    close()
  }
}

/** A caller to open for one use; an ingress caller marks the ingress until it is closed, so one is open at a time. */
interface NamedCaller {
  who: string
  open(): { caller: Caller; close(): void }
}

/** Callers the run log read accepts today: the positive controls, so the refusals cannot pass on a missing route. */
function acceptedCallers(world: RunLogWorld): NamedCaller[] {
  const remoteKey = world.provisionKey('dlsf-accepted-remote')
  const lanKey = world.provisionKey('dlsf-accepted-lan')
  return [
    { who: 'the owner on this computer', open: () => ({ caller: world.owner, close: () => {} }) },
    { who: 'a remote browser with an API key on the remote ingress', open: () => onIngress(world.ingress(remoteKey.key)) },
    { who: 'a LAN device with an API key', open: () => world.lanCaller(lanKey.key) },
  ]
}

function onIngress(remote: IngressCaller): { caller: Caller; close(): void } {
  return { caller: (method, path) => remote.response(method, path), close: () => remote.close() }
}

/** The callers checks.md lists that the run log read refuses today. */
async function refusedCallers(world: RunLogWorld): Promise<NamedCaller[]> {
  const revoked = world.provisionKey('dlsf-revoked')
  await world.revokeKey(revoked.keyId)
  const link = await mintLinkToken(world.daemon.origin, 'dlsf-link', ['models:use'])
  return [
    { who: 'no credential from the LAN with API keys required', open: () => world.lanCaller() },
    { who: 'a revoked API key from the LAN', open: () => world.lanCaller(revoked.key) },
    { who: 'a Turbo Link token on the remote ingress', open: () => onIngress(world.ingress(link.token)) },
    { who: 'a remote-access credential with every capability, none of them diagnostics', open: () => onIngress(IngressCaller.open(world.daemon, [...LINK_CAPABILITIES])) },
  ]
}
