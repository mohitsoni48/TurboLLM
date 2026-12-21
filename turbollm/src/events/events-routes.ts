// GET /api/v1/events (scalability review 4.14 / 5.10): one Server-Sent Events stream per open page,
// carrying invalidation keys from the daemon's bus. The page refetches what a key names, so its many
// short polls become slow safety nets. Payload-free by design: see bus.ts.
import type { Context, Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { holdOpen } from '../auth'
import { eventBus, type EventBus } from './bus'

/** Sent instead of a key list that outgrew {@link MAX_PENDING_KEYS}: "refetch everything". */
export const RESYNC_KEY = '*'

/** Distinct keys one connection may hold while its client is not taking them. Past this the client is
 *  behind enough that a full resync costs less than remembering what it missed, so the backlog is
 *  replaced by {@link RESYNC_KEY}: a slow page holds a bounded few bytes here, never a growing queue. */
export const MAX_PENDING_KEYS = 64

/** Under the ~100 s a Cloudflare tunnel (Turbo Link, remote access) lets a response sit silent. */
export const HEARTBEAT_MS = 25_000

/** The part of hono's SSE stream a relay writes to. */
export interface InvalidationSink {
  writeSSE(message: { event: string; data: string }): Promise<void>
  write(text: string): Promise<unknown>
}

export interface EventsRouteOptions {
  bus?: EventBus
  heartbeatMs?: number
  /** Further events a caller may hear on the same channel (media generation's, MGEN-C-105): a feed that writes its
   *  snapshot first, or null when the caller hears none. */
  feed?: (c: Context, sink: InvalidationSink) => ChannelFeed | null
  /** Whether the caller hears the invalidations (a remote credential admitted for the feed alone does not). */
  hearsInvalidations?: (c: Context) => boolean
}

/** Events another module sends on this channel. */
export interface ChannelFeed {
  start(): Promise<void>
  close(): void
}

export function registerEventsRoutes(app: Hono, opts: EventsRouteOptions = {}): void {
  app.get('/api/v1/events', (c) => serveEventChannel(c, opts))
}

/** One event channel connection: the invalidations (unless `opts.hearsInvalidations` says the caller hears none),
 *  `opts.feed`'s events after its snapshot, and a heartbeat, until the client leaves. Also the Turbo Link façade's
 *  media stream (media/http/media-events.ts), which hears the feed alone. */
export function serveEventChannel(c: Context, opts: EventsRouteOptions = {}): Response {
  const bus = opts.bus ?? eventBus
  const heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS
  // holdOpen: the key or the open LAN that let it in can go while it runs (auth.ts endStaleStreams).
  return streamSSE(c, holdOpen(c, async (stream) => {
    const relay = new InvalidationRelay(stream)
    const feed = opts.feed?.(c, stream) ?? null
    const unsubscribe = opts.hearsInvalidations?.(c) === false ? () => undefined : bus.subscribe((keys) => relay.hear(keys))
    const heartbeat = setInterval(() => relay.heartbeat(), heartbeatMs)
    // A stream whose client never told it it left (an in-process request) must not hold the daemon's exit.
    heartbeat.unref()
    try {
      await stream.write(': connected\n\n')
      await feed?.start()
      await untilClientLeaves(stream)
    } finally {
      clearInterval(heartbeat)
      unsubscribe()
      feed?.close()
    }
  }))
}

function untilClientLeaves(stream: { onAbort(listener: () => void): void }): Promise<void> {
  return new Promise<void>((resolve) => stream.onAbort(resolve))
}

/** One connection's writer: at most one write out at a time, keys heard meanwhile merged into the next. */
export class InvalidationRelay {
  private pending = new Set<string>()
  private writing = false

  constructor(private readonly sink: InvalidationSink) {}

  hear(keys: readonly string[]): void {
    for (const key of keys) this.pending.add(key)
    if (this.pending.size > MAX_PENDING_KEYS) this.pending = new Set([RESYNC_KEY])
    void this.sendPending()
  }

  /** A comment line: keeps proxies and tunnels from closing an idle stream, and the client ignores it. */
  heartbeat(): void {
    if (this.writing) return
    void this.sink.write(': keep-alive\n\n').catch(() => {})
  }

  private async sendPending(): Promise<void> {
    if (this.writing || this.pending.size === 0) return
    const data = JSON.stringify([...this.pending])
    this.pending.clear()
    this.writing = true
    try {
      await this.sink.writeSSE({ event: 'invalidate', data })
    } catch {
      /* the client went; the route's onAbort ends the stream */
    } finally {
      this.writing = false
    }
    await this.sendPending()
  }
}
