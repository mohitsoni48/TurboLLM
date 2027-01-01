// The daemon's event channel `/api/v1/events` with every feed it carries: the media events (media-channel.ts,
// MGEN-C-105) and the reload failures of the model ComfyUI unloaded (MGEN-C-036.7), which reach the owner and any
// credential holding `models:load` (SF-7), never another.
import type { Context } from 'hono'
import type { Deps } from '../deps'
import type { ComfyGuard } from '../engines/comfy-guard'
import type { ChannelFeed, EventsRouteOptions, InvalidationSink } from '../events/events-routes'
import { mediaChannel } from '../media/http/media-channel'
import { errorText, stderrWarn } from '../observability/warn-line'
import { apiCredential } from '../media/http/credential'
import { hearsReloadFailures } from './reload-status'

export const RELOAD_FAILED_EVENT = 'engine.reload_failed'
export const RELOAD_CLEARED_EVENT = 'engine.reload_cleared'

/** The channel's options: the media channel's, with the reload feed beside its feed. */
export function eventChannel(d: Deps): EventsRouteOptions {
  const media = mediaChannel(d)
  const guard = d.comfy
  if (!guard) return media
  return {
    ...media,
    // A remote credential admitted for the feeds alone (no config:read) hears no invalidations.
    hearsInvalidations: media.hearsInvalidations ?? ((c: Context) => {
      const credential = apiCredential(c, d)
      return credential.grant === null || credential.grant.includes('config:read')
    }),
    feed: (c: Context, sink: InvalidationSink) => {
      const feeds = [media.feed?.(c, sink) ?? null, hearsReloadFailures(c, d) ? reloadFeed(guard, sink) : null]
      return joinFeeds(feeds.filter((feed): feed is ChannelFeed => feed !== null))
    },
  }
}

/** Each reported failed reload, and its clearing once the model runs, as they happen. No snapshot: a page reads the
 *  failure still shown from the status. */
export function reloadFeed(guard: ComfyGuard, sink: InvalidationSink): ChannelFeed {
  let isClosed = false
  const send = (event: string, data: Record<string, unknown>): void => {
    if (isClosed) return
    sink.writeSSE({ event, data: JSON.stringify(data) }).catch((error: unknown) => {
      if (!sink.aborted && !sink.closed) stderrWarn(`[events] event stream could not send ${event}: ${errorText(error)}`)
    })
  }
  const leaveFailures = guard.onReloadFailure((failure) => {
    const options = { ctx: failure.options.model.ctx }
    send(RELOAD_FAILED_EVENT, { model: failure.modelName, model_key: failure.modelKey, options, reason: failure.reason })
  })
  const leaveCleared = guard.onReloadFailureCleared(() => send(RELOAD_CLEARED_EVENT, {}))
  return {
    start: () => Promise.resolve(),
    ended: new Promise<void>(() => undefined),
    close: () => {
      isClosed = true
      leaveFailures()
      leaveCleared()
    },
  }
}

/** One feed of several: started in order, ended when any ends, closed together. */
function joinFeeds(feeds: ChannelFeed[]): ChannelFeed | null {
  if (feeds.length < 2) return feeds[0] ?? null
  return {
    start: async () => {
      for (const feed of feeds) await feed.start()
    },
    ended: Promise.race(feeds.map((feed) => feed.ended)),
    close: () => {
      for (const feed of feeds) feed.close()
    },
  }
}
