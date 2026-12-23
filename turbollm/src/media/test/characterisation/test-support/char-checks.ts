// Small reads the characterisation checks share: the record of a media item as the owner's read answers it, the
// record of a successful store call, and the dimensions a PNG declares (to compare a record's width and height with).
import assert from 'node:assert/strict'
import type { CallResult, ContractClient, MediaRecord } from '../../test-support/contract-client'

/** The record a read of `mediaId` answers; fails naming the answer when it is not 200. */
export async function recordOf(client: ContractClient, mediaId: string): Promise<MediaRecord> {
  const read = await client.mediaRead(mediaId)
  assert.equal(read.status, 200, `the read of ${mediaId} answered ${read.status} ${JSON.stringify(read.body).slice(0, 200)}`)
  return read.body
}

/** The record of a registration that stored an item; fails naming `what` and the answer otherwise. */
export function stored(answer: CallResult<MediaRecord>, what: string): MediaRecord {
  assert.equal(answer.status, 201, `${what} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`)
  return answer.body
}

/** Width and height from a PNG's IHDR chunk. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const view = Buffer.from(bytes)
  return { width: view.readUInt32BE(16), height: view.readUInt32BE(20) }
}
