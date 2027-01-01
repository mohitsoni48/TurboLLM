// Answers for media a forwarding device keeps on its media host (MGEN-C-008, MGEN-C-058.4, MGEN-C-107): the record
// and the bytes once the host confirms it has them, the deleted view of an item the host has deleted, the host's
// storage summary for this device's link, and, while the host cannot be reached, `host_unreachable` naming its
// machine.
import type { Context } from 'hono'
import type { Forwarding } from '../backend/forwarding/forwarding'
import type { MediaItem } from '../store/media-repository'
import { fillString } from '../strings'
import { deletedView, mediaView } from './media-views'
import { refuse } from './refusal'
import { notFound } from './route-access'

export async function hostRecord(c: Context, forwarding: Forwarding, item: MediaItem): Promise<Response> {
  const read = await forwarding.media.read(item)
  if (read.kind === 'host_unreachable') return hostUnreachable(c, read.machine)
  if (read.kind === 'forward_forbidden') return refuse(c, 'forward_forbidden', { machine: read.machine })
  // Deleted on the host, and so now here: answered as a deleted item is (ERRS-C-010.2).
  if (read.kind === 'deleted') return c.json(deletedView(item))
  return read.kind === 'ok' ? c.json(mediaView(read.value)) : notFound(c)
}

export async function hostFile(c: Context, forwarding: Forwarding, item: MediaItem): Promise<Response> {
  const read = await forwarding.media.file(item.id, c.req.raw.signal)
  if (read.kind === 'host_unreachable') return hostUnreachable(c, read.machine)
  if (read.kind === 'forward_forbidden') return refuse(c, 'forward_forbidden', { machine: read.machine })
  if (read.kind !== 'ok') return notFound(c)
  const headers = { 'content-type': item.mediaType, 'content-length': String(item.bytes), 'x-content-type-options': 'nosniff' }
  return c.body(read.value, 200, headers)
}

export async function hostSummary(c: Context, forwarding: Forwarding): Promise<Response> {
  const read = await forwarding.media.summary()
  if (read.kind === 'host_unreachable') return hostUnreachable(c, read.machine)
  if (read.kind === 'forward_forbidden') return refuse(c, 'forward_forbidden', { machine: read.machine })
  if (read.kind !== 'ok') return refuse(c, 'forward_not_configured')
  return c.json(read.value.body, read.value.status === 200 ? 200 : 502)
}

/** The forwarded item or summary is on a machine that cannot be reached now. */
export function hostUnreachable(c: Context, machine: string): Response {
  const reason = fillString('mgen.media.host_unreachable', { machine })
  return c.json(
    {
      error: { category: 'host_unreachable', code: 'mgen.media.host_unreachable', reason, machine },
      host_unreachable: { machine, reason },
    },
    503,
  )
}
