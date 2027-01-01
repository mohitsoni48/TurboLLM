// The channel driver of checks.md (Harness): event channel connections (`GET /api/v1/events`, the daemon's own
// `registerEventsRoutes` with its media feed `mediaChannel`) on a running media test daemon, served in-process with a
// keep-alive interval the test sets, an invalidation bus of the test's own and the daemon's media module. A page-like
// client reads the stream (or stops reading, so the daemon's writes wait), leaves (cancels the body) at a chosen
// point, and records the connection's timeline in the vocabulary of `errs_channel_end`.
//
// The timeline is observed at the real objects: the bus's and the media event hub's `subscribe` (each release counted
// as it is called), the keep-alive timer (the interval started with the set keep-alive period), every keep-alive and
// key write attempted (`InvalidationRelay.heartbeat` and `hear`), the relay closing on its own (`MediaRelay.close`
// before the connection ended), and what the page receives. Every patch is put back by `stop()`.
import { Hono } from 'hono'
import { EventBus } from '../../../events/bus'
import { InvalidationRelay, registerEventsRoutes } from '../../../events/events-routes'
import type { MediaCredential } from '../../../media/domain/access'
import type { MediaEvent } from '../../../media/events/media-event-hub'
import { MediaRelay } from '../../../media/events/media-relay'
import { mediaChannel } from '../../../media/http/media-channel'
import type { MediaModule } from '../../../media/media-module'
import { untilDeadline } from '../../../media/test/test-support/deadline'
import { bootMediaDaemon, type MediaDaemon } from '../../../media/test/test-support/media-daemon'
import { TestBackend } from '../../../media/test/test-support/test-backend'
import type { TimelineEntry } from './channel-end'

export interface ChannelMessage {
  /** `comment` for a comment line (the connected line, a keep-alive). */
  event: string
  data: string
}

export interface SubscriberCounts {
  bus: number
  hub: number
}

export class ChannelRig {
  readonly bus = new EventBus(1)
  /** The timeline of the connection opened last. */
  timeline: TimelineEntry[] = []
  private hubSubscriptions = 0
  private readonly undo: (() => void)[] = []
  private readonly app = new Hono()
  private readonly connections: ChannelConnection[] = []

  private constructor(
    readonly daemon: MediaDaemon,
    readonly backend: TestBackend,
    readonly heartbeatMs: number,
  ) {
    registerEventsRoutes(this.app, { ...mediaChannel(daemon.deps), bus: this.bus, heartbeatMs })
    this.watchBus()
    this.watchHub()
    this.watchKeepAliveTimer()
    this.watchWrites()
  }

  static async boot(heartbeatMs: number): Promise<ChannelRig> {
    const backend = new TestBackend()
    const daemon = await bootMediaDaemon({ backends: { test: backend } })
    return new ChannelRig(daemon, backend, heartbeatMs)
  }

  get media(): MediaModule {
    const media = this.daemon.deps.media
    if (!media) throw new Error('the test daemon has no media module')
    return media.module
  }

  /** The invalidation bus's subscribers and the media relays subscribed to the media event hub. */
  counts(): SubscriberCounts {
    return { bus: this.bus.subscriberCount(), hub: this.hubSubscriptions }
  }

  /** A page opens the event channel; nothing is read until the test reads. */
  async open(): Promise<ChannelConnection> {
    this.timeline = []
    const response = await this.app.request('/api/v1/events')
    if (response.status !== 200 || !response.body) throw new Error(`the event channel answered ${response.status}`)
    const connection = new ChannelConnection(response.body, this.timeline)
    this.connections.push(connection)
    return connection
  }

  /** Every media event viewer may see, through the media module's hub. */
  publish(name: string, data: Record<string, unknown>): void {
    this.media.events.publish({ name, data, credential: null } as unknown as MediaEvent)
  }

  /** The next media snapshot waits until the returned release is called. */
  holdSnapshot(): { release(): void; settled: Promise<void> } {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let settle: () => void = () => undefined
    const settled = new Promise<void>((resolve) => {
      settle = resolve
    })
    this.replaceSnapshotOnce(async (original, viewer) => {
      await gate
      try {
        return await original(viewer)
      } finally {
        setImmediate(settle)
      }
    })
    return { release, settled }
  }

  /** The next media snapshot fails with `message`. */
  failSnapshotOnce(message: string): void {
    this.replaceSnapshotOnce(async () => {
      throw new Error(message)
    })
  }

  async stop(): Promise<void> {
    for (const connection of this.connections) await connection.close()
    for (const undo of this.undo.reverse()) undo()
    await this.daemon.stop()
  }

  private replaceSnapshotOnce(build: (original: MediaModule['snapshot'], viewer: MediaCredential) => Promise<Record<string, unknown>>): void {
    const media = this.media as { snapshot: MediaModule['snapshot'] }
    const original = media.snapshot.bind(this.media)
    media.snapshot = (viewer) => {
      Reflect.deleteProperty(media, 'snapshot')
      return build(original, viewer)
    }
    this.undo.push(() => Reflect.deleteProperty(media, 'snapshot'))
  }

  private watchBus(): void {
    const subscribe = this.bus.subscribe.bind(this.bus)
    this.bus.subscribe = (listener) => {
      this.timeline.push('bus_subscribe')
      const release = subscribe(listener)
      const timeline = this.timeline
      return () => {
        timeline.push('bus_release')
        release()
      }
    }
  }

  private watchHub(): void {
    const hub = this.media.events
    const subscribe = hub.subscribe.bind(hub)
    hub.subscribe = (listener) => {
      this.timeline.push('relay_subscribe')
      this.hubSubscriptions++
      const release = subscribe(listener)
      const timeline = this.timeline
      let isReleased = false
      return () => {
        timeline.push('relay_release')
        if (!isReleased) this.hubSubscriptions--
        isReleased = true
        return release()
      }
    }
    this.undo.push(() => Reflect.deleteProperty(hub, 'subscribe'))
  }

  private watchKeepAliveTimer(): void {
    const setIntervalBefore = globalThis.setInterval
    const clearIntervalBefore = globalThis.clearInterval
    const keepAlives = new Map<unknown, TimelineEntry[]>()
    globalThis.setInterval = ((handler: () => void, ms?: number) => {
      const handle = setIntervalBefore(handler, ms)
      if (ms === this.heartbeatMs) {
        this.timeline.push('keepalive_start')
        keepAlives.set(handle, this.timeline)
      }
      return handle
    }) as typeof setInterval
    globalThis.clearInterval = ((handle?: Parameters<typeof clearInterval>[0]) => {
      keepAlives.get(handle)?.push('keepalive_stop')
      keepAlives.delete(handle)
      clearIntervalBefore(handle)
    }) as typeof clearInterval
    this.undo.push(() => {
      globalThis.setInterval = setIntervalBefore
      globalThis.clearInterval = clearIntervalBefore
    })
  }

  private watchWrites(): void {
    const rig = this
    const relayProto = InvalidationRelay.prototype as unknown as Record<'heartbeat' | 'hear', (...args: unknown[]) => void>
    const heartbeat = relayProto.heartbeat
    const hear = relayProto.hear
    relayProto.heartbeat = function (this: unknown, ...args: unknown[]) {
      rig.timeline.push('write:keepalive')
      return heartbeat.apply(this, args)
    }
    relayProto.hear = function (this: unknown, ...args: unknown[]) {
      rig.timeline.push('write:key')
      return hear.apply(this, args)
    }
    const mediaProto = MediaRelay.prototype as unknown as Record<'close', (...args: unknown[]) => void>
    const close = mediaProto.close
    mediaProto.close = function (this: unknown, ...args: unknown[]) {
      const ended = rig.timeline.some((entry) => entry === 'page_left' || entry === 'stream_ended' || entry === 'relay_closed')
      if (!ended) rig.timeline.push('relay_closed')
      return close.apply(this, args)
    }
    this.undo.push(() => {
      relayProto.heartbeat = heartbeat
      relayProto.hear = hear
      mediaProto.close = close
    })
  }
}

/** One page's connection: what it read, in order, and its timeline. */
export class ChannelConnection {
  readonly messages: ChannelMessage[] = []
  isEnded = false
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  private readonly decoder = new TextDecoder()
  private buffer = ''
  private pendingRead: Promise<boolean> | null = null
  private hasLeft = false

  constructor(
    body: ReadableStream<Uint8Array>,
    private readonly timeline: TimelineEntry[],
  ) {
    this.reader = body.getReader()
  }

  /** Reads until `match` holds for a message read, or fails at the deadline naming `what`. */
  async readUntil(match: (message: ChannelMessage) => boolean, what: string, deadlineMs = 15_000): Promise<ChannelMessage> {
    const started = Date.now()
    for (;;) {
      const found = this.messages.find(match)
      if (found) return found
      if (this.isEnded) throw new Error(`the stream ended before ${what}`)
      const left = deadlineMs - (Date.now() - started)
      if (left <= 0) throw new Error(`${what} not read within ${deadlineMs} ms`)
      await untilDeadline(this.readOnce(), `the page reading for ${what}`, () => `read ${this.messages.length} messages`, left)
    }
  }

  /** Keeps reading for `ms`, taking whatever the daemon writes meanwhile, then stops reading. */
  async readFor(ms: number): Promise<void> {
    const until = Date.now() + ms
    while (!this.isEnded && Date.now() < until) {
      const left = Math.max(1, until - Date.now())
      await Promise.race([this.readOnce(), new Promise((resolve) => setTimeout(resolve, left))])
    }
  }

  /** Reads until the daemon ends the response; fails at the deadline when it stays open. */
  async untilEnded(deadlineMs = 10_000): Promise<void> {
    const started = Date.now()
    while (!this.isEnded) {
      const left = deadlineMs - (Date.now() - started)
      if (left <= 0) throw new Error(`the daemon did not end the stream within ${deadlineMs} ms; read: ${this.describe()}`)
      await untilDeadline(this.readOnce(), 'the stream to end', () => `still open; read: ${this.describe()}`, left)
    }
  }

  /** The page leaves: it cancels the response body, as a closed tab or a navigation does. */
  async leave(): Promise<void> {
    this.timeline.push('page_left')
    this.hasLeft = true
    await this.reader.cancel()
  }

  named(event: string): ChannelMessage[] {
    return this.messages.filter((message) => message.event === event)
  }

  async close(): Promise<void> {
    if (!this.hasLeft && !this.isEnded) await this.reader.cancel().catch(() => undefined)
  }

  private readOnce(): Promise<boolean> {
    this.pendingRead ??= this.reader.read().then(({ done, value }) => {
      this.pendingRead = null
      if (done) {
        this.isEnded = true
        this.timeline.push('stream_ended')
        return false
      }
      this.take(this.decoder.decode(value, { stream: true }))
      return true
    })
    return this.pendingRead
  }

  private take(text: string): void {
    this.buffer += text
    for (let end = this.buffer.indexOf('\n\n'); end >= 0; end = this.buffer.indexOf('\n\n')) {
      const block = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 2)
      const message = parseBlock(block)
      this.messages.push(message)
      const written = writtenEntry(message)
      if (written) this.timeline.push(written)
    }
  }

  private describe(): string {
    return this.messages.map((message) => message.event).join(', ')
  }
}

function parseBlock(block: string): ChannelMessage {
  if (block.startsWith(':')) return { event: 'comment', data: block.slice(1).trim() }
  let event = 'message'
  const data: string[] = []
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  return { event, data: data.join('\n') }
}

/** The timeline's name for what the page received; keep-alives and keys are recorded where they are attempted. */
function writtenEntry(message: ChannelMessage): TimelineEntry | null {
  if (message.event === 'comment') return message.data === 'connected' ? 'write:connected' : null
  if (message.event === 'invalidate') return null
  return message.event === 'mgen.snapshot' ? 'write:snapshot' : 'write:event'
}
