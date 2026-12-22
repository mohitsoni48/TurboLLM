// Requests that need the chat model (checks.md, Harness, "chat turn"): `chat_turn` through the daemon's own chat route
// and `model_request` through the model router, each tracked so a test can tell "held" (still open, no answer) from
// "answered" or "refused" without sleeping: it checks the request at a point the daemon has already passed (an answer
// to a later call), where a refusal would already have arrived.
import assert from 'node:assert/strict'

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }

export interface Tracked<T> {
  /** Settles once the request is answered or fails; never rejects. */
  readonly result: Promise<Settled<T>>
  readonly settled: boolean
  /** What the request ended with, for assertion messages. */
  describe(): string
}

export function track<T>(request: Promise<T>): Tracked<T> {
  let outcome: Settled<T> | null = null
  const result = request.then(
    (value): Settled<T> => (outcome = { ok: true, value }),
    (error: unknown): Settled<T> => (outcome = { ok: false, error }),
  )
  return {
    result,
    get settled() {
      return outcome !== null
    },
    describe() {
      if (outcome === null) return 'still open'
      return outcome.ok ? String(JSON.stringify(outcome.value)).slice(0, 400) : String(outcome.error)
    },
  }
}

/** Fails unless the in-process `request` is still open once the daemon has run every step it can take without I/O
 *  (`checkpoint`): a refusal is decided in those steps, so it would have arrived. */
export async function assertHeld(request: Tracked<unknown>, checkpoint: Promise<unknown>, message: string): Promise<void> {
  await Promise.race([request.result, checkpoint])
  assert.equal(request.settled, false, `${message}: it was answered instead of held: ${request.describe()}`)
}

/** A chat turn as it goes: its response head (a held turn's stream opens and stays open) and its end. */
export interface HeldChatTurn extends Tracked<ChatOutcome> {
  readonly opened: Promise<{ status: number; stream: boolean }>
}

/** Fails unless the turn's answer is an open event stream with no end yet: a refusal answers with a JSON error. */
export async function assertChatHeld(turn: HeldChatTurn, message: string): Promise<void> {
  const head = await turn.opened
  if (!head.stream) await turn.result
  assert.ok(head.stream && !turn.settled, `${message}: it was answered instead of held: ${turn.describe()}`)
}

/** What one chat turn ended with: a refusal before the stream, or the stream's frames. */
export interface ChatOutcome {
  status: number
  refusal: { code?: string; message?: string } | null
  events: { event: string; data: Record<string, unknown> }[]
  /** The reply text of the `done` frame. */
  reply: string | null
  /** The `error` frame, if the turn ended with one. */
  error: { code?: string; message?: string } | null
}

/** One chat turn through `POST /api/v1/conversations/:id/messages`, read to the end of its stream. The signal is the
 *  test's own teardown: the client sets no deadline of its own (the method's "timeout: none"). */
export function startChatTurn(origin: string, conversationId: string, signal: AbortSignal, model?: string): HeldChatTurn {
  return startChatStream(origin, `/api/v1/conversations/${encodeURIComponent(conversationId)}/messages`, signal, { content: 'hello', ...(model ? { model } : {}) })
}

/** One request of a chat route that answers with the turn's event stream (`POST .../messages` with any body, `POST
 *  .../continue`), read to the end of its stream, or to its refusal. */
export function startChatStream(origin: string, path: string, signal: AbortSignal, body: Record<string, unknown>): HeldChatTurn {
  let head!: (value: { status: number; stream: boolean }) => void
  const opened = new Promise<{ status: number; stream: boolean }>((resolve) => {
    head = resolve
  })
  const run = async (): Promise<ChatOutcome> => {
    const res = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal,
    })
    const stream = (res.headers.get('content-type') ?? '').includes('text/event-stream')
    head({ status: res.status, stream })
    return readOutcome(res, stream)
  }
  const tracked = track(run())
  void tracked.result.then((settled) => {
    if (!settled.ok) head({ status: 0, stream: false })
  })
  return Object.assign(tracked, { opened })
}

async function readOutcome(res: Response, stream: boolean): Promise<ChatOutcome> {
  const text = await res.text()
  if (!stream) {
    const parsed = parseJson(text) as { error?: { code?: string; message?: string } } | null
    return { status: res.status, refusal: parsed?.error ?? { message: text.slice(0, 200) }, events: [], reply: null, error: null }
  }
  const events = parseFrames(text)
  const done = events.find((e) => e.event === 'done')
  const failed = events.find((e) => e.event === 'error')
  const message = done?.data.message as { content?: string } | undefined
  return {
    status: res.status,
    refusal: null,
    events,
    reply: message?.content ?? null,
    error: failed ? (failed.data as { code?: string; message?: string }) : null,
  }
}

function parseFrames(text: string): { event: string; data: Record<string, unknown> }[] {
  const frames: { event: string; data: Record<string, unknown> }[] = []
  for (const block of text.split('\n\n')) {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (data.length > 0) frames.push({ event, data: (parseJson(data.join('\n')) ?? {}) as Record<string, unknown> })
  }
  return frames
}

function parseJson(text: string): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}
