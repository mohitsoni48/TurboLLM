// The one route table of the web fake daemon (test-support TSUP-C-040; seam plan section 4.9). It is the page's only
// `fetch` replacement: every fake daemon layer (generation, chat, gallery, cards, composer, workflows, downloads) and
// every per-test route registers a handler on it, and every request the page makes (fetch or the gallery's fake
// XMLHttpRequest) is recorded once, at entry, in its one request log. Which handler answers first is fixed by its layer,
// never by the order the layers were installed in: per-test routes, then downloads, composer, cards, gallery,
// workflows, chat and the generation daemon below them all. A handler answers, passes with null, or calls `next()` for
// the answer of the layers below to change it (middleware). The table is created on first use, and setup.ts resets it
// after every test. Nothing here reaches a real host.
import { vi } from 'vitest'
import { ReleaseHold } from './release-hold'

export { ReleaseHold } from './release-hold'

export const PAGE_ORIGIN = 'http://localhost:3000'

export type Layer = 'test' | 'downloads' | 'composer' | 'cards' | 'gallery' | 'workflows' | 'chat' | 'generation'

const PRECEDENCE: readonly Layer[] = ['test', 'downloads', 'composer', 'cards', 'gallery', 'workflows', 'chat', 'generation']

/** One request as the request log keeps it. */
export interface RecordedRequest {
  method: string
  /** Absolute URL as the page asked for it (relative URLs resolved against the page). */
  href: string
  path: string
  /** JSON bodies parsed, other text as sent, a Blob or FormData as sent, none as null. */
  body: unknown
}

/** One request as a handler sees it. */
export interface RouteRequest extends RecordedRequest {
  url: URL
  /** What the page passed to `fetch` (an XMLHttpRequest's send is given as `init.body`). */
  input: RequestInfo | URL
  init: RequestInit | undefined
  transport: 'fetch' | 'xhr'
  /** The log entry of this request. */
  readonly entry: RecordedRequest
}

export type Next = () => Promise<Response | null>
export type RouteHandler = (request: RouteRequest, next: Next) => Promise<Response | null> | Response | null

export interface FakeDaemonTable {
  /** Every request the table received, once each, in arrival order. */
  readonly requests: RecordedRequest[]
  /** Adds `handler` on `layer`; the returned function removes it. */
  route(layer: Layer, handler: RouteHandler): () => void
  /** Holds the answer of every request `match` accepts (the request reaches the layers at once) until the returned
   *  release is called; one never released fails at the hold deadline. */
  hold(match: (request: RouteRequest) => boolean): () => void
  /** Which layer answered a logged request, or is answering it now (undefined: none did, or it failed). */
  answeredBy(entry: RecordedRequest): Layer | undefined
  /** How a logged request was sent. */
  transportOf(entry: RecordedRequest): 'fetch' | 'xhr'
  /** A hold a layer's own route waits on (a held send, cancel or listing); the table lets go of it when the test ends. */
  gate(what: string): ReleaseHold
  /** Answers a request the page sent other than by `fetch` (the fake XMLHttpRequest's send). */
  answer(method: string, url: string, body: unknown, transport: 'xhr'): Promise<Response>
}

interface Route {
  layer: Layer
  handler: RouteHandler
}

interface ActiveHold {
  match(request: RouteRequest): boolean
  hold: ReleaseHold
}

class RouteTable implements FakeDaemonTable {
  readonly requests: RecordedRequest[] = []
  readonly fetch: typeof fetch = (input, init) => this.received(input, init, 'fetch')
  private readonly routes: Route[] = []
  private readonly holds = new Set<ActiveHold>()
  private readonly gates = new Set<ReleaseHold>()
  private readonly answered = new WeakMap<RecordedRequest, Layer>()
  private readonly answering = new WeakMap<RecordedRequest, Layer>()
  private readonly transports = new WeakMap<RecordedRequest, 'fetch' | 'xhr'>()

  route(layer: Layer, handler: RouteHandler): () => void {
    const route = { layer, handler }
    this.routes.push(route)
    return () => {
      const at = this.routes.indexOf(route)
      if (at >= 0) this.routes.splice(at, 1)
    }
  }

  hold(match: (request: RouteRequest) => boolean): () => void {
    const active: ActiveHold = { match, hold: new ReleaseHold('a request held by the fake daemon table') }
    this.holds.add(active)
    return () => {
      this.holds.delete(active)
      active.hold.release()
    }
  }

  gate(what: string): ReleaseHold {
    const hold = new ReleaseHold(what)
    this.gates.add(hold)
    return hold
  }

  answeredBy(entry: RecordedRequest): Layer | undefined {
    return this.answered.get(entry) ?? this.answering.get(entry)
  }

  transportOf(entry: RecordedRequest): 'fetch' | 'xhr' {
    return this.transports.get(entry) ?? 'fetch'
  }

  answer(method: string, url: string, body: unknown, transport: 'xhr'): Promise<Response> {
    return this.received(url, { method, body: body as BodyInit | null }, transport)
  }

  /** Lets go of everything the ended test still held. */
  abandon(): void {
    for (const active of this.holds) active.hold.abandon()
    for (const gate of this.gates) gate.abandon()
    this.holds.clear()
    this.gates.clear()
    this.routes.length = 0
  }

  private async received(input: RequestInfo | URL, init: RequestInit | undefined, transport: 'fetch' | 'xhr'): Promise<Response> {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, PAGE_ORIGIN)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const entry: RecordedRequest = { method, href: url.href, path: url.pathname, body: await bodyOf(input, init) }
    this.requests.push(entry)
    this.transports.set(entry, transport)
    const request: RouteRequest = { ...entry, url, input, init, transport, entry }
    const holds = [...this.holds].filter((active) => active.match(request)).map((active) => active.hold)
    if (holds.length === 0) return this.dispatch(request)
    const outcome = this.dispatch(request).then(
      (response) => ({ response }),
      (failure: unknown) => ({ failure }),
    )
    for (const hold of holds) await hold.wait()
    const settled = await outcome
    if ('failure' in settled) throw settled.failure
    return settled.response
  }

  private async dispatch(request: RouteRequest): Promise<Response> {
    const chain = PRECEDENCE.flatMap((layer) => this.routes.filter((route) => route.layer === layer).reverse())
    const at = async (index: number): Promise<Response | null> => {
      const route = chain[index]
      if (!route) return null
      const next = () => at(index + 1)
      this.answering.set(request.entry, route.layer)
      let answer: Response | null
      try {
        answer = await route.handler(request, next)
      } catch (failure) {
        this.answering.delete(request.entry)
        throw failure
      }
      if (answer === null) {
        this.answering.delete(request.entry)
        return next()
      }
      if (!this.answered.has(request.entry)) this.answered.set(request.entry, route.layer)
      return answer
    }
    return (await at(0)) ?? notFound()
  }
}

async function bodyOf(input: RequestInfo | URL, init: RequestInit | undefined): Promise<unknown> {
  const body = init?.body ?? (input instanceof Request && input.body ? await input.clone().text() : null)
  if (typeof body !== 'string') return body ?? null
  if (body.length === 0) return body
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) return body
    throw error
  }
}

function notFound(): Response {
  return new Response(JSON.stringify({ error: { code: 'not_found', message: 'not found' } }), { status: 404, headers: { 'content-type': 'application/json' } })
}

const current: { table: RouteTable | null; before: PropertyDescriptor | undefined } = { table: null, before: undefined }

/** The test's route table, created on first use; it stands in as the page's `fetch` from then on. */
export function fakeDaemonTable(): FakeDaemonTable {
  if (!current.table) {
    current.table = new RouteTable()
    current.before = Object.getOwnPropertyDescriptor(globalThis, 'fetch')
    vi.stubGlobal('fetch', current.table.fetch)
  }
  return current.table
}

/** Ends the test's table: its routes and holds go, and the page's `fetch` is again the one before the table. Other
 *  globals the test stubbed are left to it. */
export function resetFakeDaemonTable(): void {
  const table = current.table
  if (!table) return
  table.abandon()
  current.table = null
  if (globalThis.fetch !== table.fetch) return
  if (current.before) Object.defineProperty(globalThis, 'fetch', current.before)
  else Reflect.deleteProperty(globalThis, 'fetch')
}
