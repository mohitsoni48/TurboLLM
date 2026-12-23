// Characterisation (downloads-safety, DLSF-C-050.9; checks.md contract:dlsf-forwarded-host-unreachable, also run on
// the baseline build): with the media host out of reach, a download address minted on the forwarding device while the
// host was reachable answers the host_unreachable refusal naming the host's machine, with or without `Range`, and
// serves no bytes of the file.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HOST_MACHINE } from './test-support/forward-pair'
import { bootForwardedTransferWorld } from './test-support/forwarded-transfer-world'
import { TransferReading, type TransferOutcome } from './test-support/transfer-reading'
import { specStrings } from './test-support/vectors'

interface Refusal {
  error?: { category?: string; code?: string; reason?: string; machine?: string }
}

function hostUnreachableReason(): string {
  return specStrings()['mgen.media.host_unreachable'].replace('{machine}', HOST_MACHINE)
}

function assertRefusedUnreachable(answer: TransferOutcome, fileBytes: Buffer, what: string): void {
  const body = JSON.parse(answer.bytes.toString('utf8') || '{}') as Refusal
  assert.deepEqual(
    { status: answer.status, category: body.error?.category, code: body.error?.code, reason: body.error?.reason, machine: body.error?.machine },
    { status: 503, category: 'host_unreachable', code: 'mgen.media.host_unreachable', reason: hostUnreachableReason(), machine: HOST_MACHINE },
    `${what} answered ${answer.status} ${answer.bytes.toString('utf8').slice(0, 200)}`,
  )
  assert.equal(answer.bytes.includes(fileBytes.subarray(0, 64)), false, `${what} carried no bytes of the file`)
}

test('DLSF-C-050.9 characterisation: with the media host out of reach, a forwarded download address answers mgen.media.host_unreachable and serves no bytes', async (t) => {
  const world = await bootForwardedTransferWorld(t)
  const address = await world.forwardedAddress(world.image, 'download')
  world.pair.proxy.cut()
  const forwarder = world.pair.forwarder.origin
  assertRefusedUnreachable(await TransferReading.fetch(forwarder, address), world.image.bytes, 'the address with no Range')
  assertRefusedUnreachable(await TransferReading.fetch(forwarder, address, { range: 'bytes=0-99' }), world.image.bytes, 'the address asked for bytes 0-99')
})
