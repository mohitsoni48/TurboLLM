// The media host's answer to a forwarding device's read of one item's record (error surfacing ERRS-C-010, ERRS-C-104),
// in one place for every reader: a record the host marks deleted is not a live one, whatever its status.
import type { HostAnswer } from './link-media-client'

export type HostRecord = 'live' | 'deleted' | 'unreachable' | 'forbidden' | 'not_found'

/** What the host says of item `mediaId`: live, deleted there, out of reach, refusing this device's token, or not
 *  there (any other answer). */
export async function readHostRecord(client: { mediaRecord(mediaId: string): Promise<HostAnswer> }, mediaId: string): Promise<HostRecord> {
  const answer = await client.mediaRecord(mediaId)
  if (answer.kind === 'unreachable') return 'unreachable'
  if (answer.status === 403) return 'forbidden'
  if (answer.status < 200 || answer.status >= 300) return 'not_found'
  return answer.body.deleted === true ? 'deleted' : 'live'
}
