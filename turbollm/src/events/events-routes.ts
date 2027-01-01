// GET /api/v1/events (scalability review 4.14 / 5.10): one Server-Sent Events stream per open page,
// carrying invalidation keys from the daemon's bus. The page refetches what a key names, so its many
// short polls become slow safety nets. Payload-free by design: see bus.ts.
import type { Context, Hono } from 'hono'
import { type SSEStreamingApi, streamSSE } from 'hono/streaming'
import { holdOpen } from '../auth'
import { errorText, oncePer, stderrWarn, type WarnLine } from '../observability/warn-line'
import { eventBus, type EventBus } from './bus'

/** Sent instead of a key list that outgrew {@link MAX_PENDING_KEYS}: "refetch everything". */
export const RESYNC_KEY = '*'

/** Distinct keys one connection may hold while its client is not taking them. Past this the client is
 *  behind enough that a full resync costs less than remembering what it missed, so the backlog is
 *  replaced by {@link RESYNC_KEY}: a slow page holds a bounded few bytes here, never a growing queue. */
export const MAX_PENDING_KEYS = 64

/** Under the ~100 s a Cloudflare tunnel (Turbo Link, remote access) lets a response sit silent. */
export const HEARTBEAT_MS = 25_000

/** The part of hono's SSE stream a relay writes to. `aborted` and `closed` tell a write to a page that has gone
 *  from any other failure (ERRS-C-106); a sink without them is taken to be open. */
export interface InvalidationSink {
  readonly aborted?: boolean
  readonly closed?: boolean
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
  warn?: WarnLine
}

/** Events another module sends on this channel. */
export interface ChannelFeed {
  start(): Promise<void>
  /** Settles when the feed has closed on its own (a page too far behind, a write that failed): the connection then
   *  ends, so the page reconnects to a fresh snapshot (ERRS-C-014). */
  readonly ended: Promise<void>
  close(): void
}

export function registerEventsRoutes(app: Hono, opts: EventsRouteOptions = {}): void {
  app.get('/api/v1/events', (c) => serveEventChannel(c, opts))
}

/** One event channel connection: the invalidations (unless `opts.hearsInvalidations` says the caller hears none),
 *  `opts.feed`'s events after its snapshot, and a heartbeat, until the client leaves. Also the Turbo Link façade's
 *  media stream (media/http/media-events.ts), which hears the feed alone. */
export function serveEventChannel(c: Context, opts: EventsRouteOptions = {}): Response {
  // holdOpen: the key or the open LAN that let it in can go while it runs (auth.ts endStaleStreams).
  return streamSSE(c, holdOpen(c, (stream) => runConnection(c, stream, opts)))
}

/** The connection's life. The leave is listened for before the first write, as hono tells only the listeners present
 *  when the page goes; the connection ends at whichever comes first of the page leaving and the feed closing, and its
 *  subscription, keep-alive and feed are released exactly once, even when the page leaves while starting
 *  (ERRS-C-015, ERRS-C-110). */
async function runConnection(c: Context, stream: SSEStreamingApi, opts: EventsRouteOptions): Promise<void> {
  const bus = opts.bus ?? eventBus
  const clientLeaves = untilClientLeaves(stream)
  const relay = new InvalidationRelay(stream, opts.warn)
  const feed = opts.feed?.(c, stream) ?? null
  const unsubscribe = opts.hearsInvalidations?.(c) === false ? () => undefined : bus.subscribe((keys) => relay.hear(keys))
  const heartbeat = setInterval(() => relay.heartbeat(), opts.heartbeatMs ?? HEARTBEAT_MS)
  // A stream whose client never told it it left (an in-process request) must not hold the daemon's exit.
  heartbeat.unref()
  try {
    await Promise.race([startConnection(stream, feed), clientLeaves])
    await Promise.race([clientLeaves, feed?.ended ?? clientLeaves])
  } finally {
    clearInterval(heartbeat)
    unsubscribe()
    feed?.close()
  }
}

async function startConnection(stream: InvalidationSink, feed: ChannelFeed | null): Promise<void> {
  await stream.write(': connected\n\n')
  await feed?.start()
}

function untilClientLeaves(stream: SSEStreamingApi): Promise<void> {
  if (stream.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => stream.onAbort(resolve))
}

/** One connection's writer: at most one write out at a time, keys heard meanwhile merged into the next. A write that
 *  fails while the page is still there writes one line per connection, naming the write and never the keys; one that
 *  fails because the page has gone is silent (ERRS-C-003, ERRS-C-106). */
export class InvalidationRelay {
  private pending = new Set<string>()
  private writing = false
  private readonly warnFailure: WarnLine

  constructor(
    private readonly sink: InvalidationSink,
    warn: WarnLine = stderrWarn,
  ) {
    this.warnFailure = oncePer(warn)
  }

  hear(keys: readonly string[]): void {
    for (const key of keys) this.pending.add(key)
    if (this.pending.size > MAX_PENDING_KEYS) this.pending = new Set([RESYNC_KEY])
    void this.sendPending()
  }

  /** A comment line: keeps proxies and tunnels from closing an idle stream, and the client ignores it. */
  heartbeat(): void {
    if (this.writing) return
    this.sink.write(': keep-alive\n\n').catch((error: unknown) => this.writeFailed('keep-alive', error))
  }

  private async sendPending(): Promise<void> {
    if (this.writing || this.pending.size === 0) return
    const data = JSON.stringify([...this.pending])
    this.pending.clear()
    this.writing = true
    try {
      await this.sink.writeSSE({ event: 'invalidate', data })
    } catch (error) {
      this.writeFailed('invalidation write', error)
    } finally {
      this.writing = false
    }
    await this.sendPending()
  }

  /** A page that has gone is not a failure: the connection ends on its leave. */
  private writeFailed(write: string, error: unknown): void {
    if (this.sink.aborted || this.sink.closed) return
    this.warnFailure(`[events] event stream ${write} failed: ${errorText(error)}`)
  }
}
