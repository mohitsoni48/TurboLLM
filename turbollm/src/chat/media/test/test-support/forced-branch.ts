// The media probe of the regenerate, edit and fork checks (checks.md, Harness, "media probe"): the parent's storage
// summary, the media files on disk, and the store's announcements on the event channel (`media.added` for every item
// registered or copied, `media.deleted` for every item deleted), so a check counts store calls without reaching into
// the store. Also the media item IDs a forced reply's job stored.
import assert from 'node:assert/strict'
import { storedFiles } from '../../../../media/test/test-support/store-fixture'
import type { ChatMediaRig } from './chat-media-rig'
import type { AcceptedForcedSend } from './forced-send'

export interface MediaProbe {
  count: number
  bytes: number
  files: string[]
  added: number
  deleted: number
}

export async function probeMedia(rig: ChatMediaRig): Promise<MediaProbe> {
  const summary = await rig.client.summary()
  assert.equal(summary.status, 200, `the storage summary answered ${summary.status}`)
  return {
    count: summary.body.total.count,
    bytes: summary.body.total.bytes,
    files: storedFiles(rig.daemon).sort(),
    added: rig.log.named('media.added').length,
    deleted: rig.log.named('media.deleted').length,
  }
}

/** `media.deleted` announcements naming `mediaId`. */
export function deletionsOf(rig: ChatMediaRig, mediaId: string): number {
  return rig.log.named('media.deleted').filter((e) => e.data.id === mediaId).length
}

/** Waits for the forced send's job to end done and returns the one media item ID it stored; the turn is finished. */
export async function onlyMediaId(rig: ChatMediaRig, forced: AcceptedForcedSend): Promise<string> {
  const end = await rig.ended(forced.jobId)
  await forced.turn.finished()
  const ids = (end.data.end as { media_ids?: string[] } | undefined)?.media_ids ?? []
  assert.equal(ids.length, 1, `job ${forced.jobId} stored one item: ${JSON.stringify(end.data)}`)
  return ids[0]
}

/** IDs of every media item the parent's listing holds, across all pages. */
export async function listedMediaIds(rig: ChatMediaRig): Promise<string[]> {
  return (await rig.client.listAllPages()).flat()
}
