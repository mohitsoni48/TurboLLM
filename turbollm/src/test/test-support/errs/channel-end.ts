// Vector judge `errs_channel_end` (specs/error-surfacing/validation/vectors/errs_channel_end.json, reference
// tools/reference/errs_channel_end.py): one event channel connection's recorded timeline (ERRS-C-014, ERRS-C-015,
// ERRS-C-110).

export type TimelineEntry =
  | 'bus_subscribe'
  | 'bus_release'
  | 'relay_subscribe'
  | 'relay_release'
  | 'keepalive_start'
  | 'keepalive_stop'
  | 'write:connected'
  | 'write:snapshot'
  | 'write:event'
  | 'write:key'
  | 'write:keepalive'
  | 'page_left'
  | 'relay_closed'
  | 'stream_ended'

export type ChannelEndViolation = 'not_released' | 'released_twice' | 'not_ended' | 'write_after_end' | 'out_of_order'

const ENDINGS: readonly TimelineEntry[] = ['page_left', 'relay_closed', 'stream_ended']
const HELD: readonly [TimelineEntry, TimelineEntry][] = [
  ['bus_subscribe', 'bus_release'],
  ['relay_subscribe', 'relay_release'],
  ['keepalive_start', 'keepalive_stop'],
]
const AFTER_END_WRITES: readonly TimelineEntry[] = ['write:keepalive', 'write:key']

export function judgeChannelEnd(timeline: readonly TimelineEntry[]): ChannelEndViolation[] {
  const end = timeline.findIndex((entry) => ENDINGS.includes(entry))
  const violations = new Set<ChannelEndViolation>()
  for (const [start, release] of HELD) {
    const started = count(timeline, start)
    const released = count(timeline, release)
    if (end >= 0 && released < started) violations.add('not_released')
    if (released > started) violations.add('released_twice')
  }
  if (isRelayCloseUnended(timeline)) violations.add('not_ended')
  if (end >= 0 && timeline.slice(end + 1).some((entry) => AFTER_END_WRITES.includes(entry))) violations.add('write_after_end')
  if (isOutOfOrder(timeline)) violations.add('out_of_order')
  return [...violations].sort()
}

function count(timeline: readonly TimelineEntry[], entry: TimelineEntry): number {
  return timeline.filter((each) => each === entry).length
}

function isRelayCloseUnended(timeline: readonly TimelineEntry[]): boolean {
  const closedAt = timeline.indexOf('relay_closed')
  if (closedAt < 0) return false
  const pageGone = timeline.slice(0, closedAt).includes('page_left')
  return !pageGone && !timeline.slice(closedAt).includes('stream_ended')
}

function isOutOfOrder(timeline: readonly TimelineEntry[]): boolean {
  const writes = timeline.filter((entry) => entry.startsWith('write:'))
  return precedes(writes, 'write:snapshot', 'write:connected') || precedes(writes, 'write:event', 'write:snapshot')
}

function precedes(writes: readonly TimelineEntry[], later: TimelineEntry, earlier: TimelineEntry): boolean {
  return writes.includes(later) && (!writes.includes(earlier) || writes.indexOf(later) < writes.indexOf(earlier))
}
