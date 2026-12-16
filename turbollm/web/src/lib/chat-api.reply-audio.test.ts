// What POST /messages is sent: `replyAudio` appears only when asked for, so every other send's body is what it was.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reportHeard, reportHeardChars, sendMessage } from './chat-api'

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockImplementation(async () => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

async function sentBody(...args: Parameters<typeof sendMessage> extends [infer _C, infer _T, infer _S, ...infer Rest] ? Rest : never): Promise<Record<string, unknown>> {
  for await (const _ of sendMessage('c1', 'hi', new AbortController().signal, ...args)) { /* drain */ }
  return JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
}

describe('sendMessage replyAudio', () => {
  it('is sent as true when asked for, beside the clips', async () => {
    const body = await sentBody(undefined, undefined, undefined, undefined, undefined, undefined, undefined, ['data:audio/wav;base64,AA'], true)
    expect(body.replyAudio).toBe(true)
    expect(body.audio).toEqual(['data:audio/wav;base64,AA'])
  })

  it('is left out when false or absent: the body has no such key', async () => {
    const withFalse = await sentBody(undefined, undefined, undefined, undefined, undefined, undefined, undefined, ['data:audio/wav;base64,AA'], false)
    expect('replyAudio' in withFalse).toBe(false)
    fetchMock.mockClear()
    const plain = await sentBody()
    expect('replyAudio' in plain).toBe(false)
    expect(plain).toEqual({ content: 'hi' })
  })
})

describe('sendMessage streamAudio', () => {
  const clipArgs: [undefined, undefined, undefined, undefined, undefined, undefined, undefined, string[], boolean] =
    [undefined, undefined, undefined, undefined, undefined, undefined, undefined, ['data:audio/wav;base64,AA'], true]

  it('is sent as true when asked for, after the spoken-reply request', async () => {
    const body = await sentBody(...clipArgs, true)
    expect(body.streamAudio).toBe(true)
    expect(body.replyAudio).toBe(true)
  })

  it('is left out when false or absent: the body is byte for byte today\'s', async () => {
    const withFalse = await sentBody(...clipArgs, false)
    fetchMock.mockClear()
    const absent = await sentBody(...clipArgs)
    expect('streamAudio' in withFalse).toBe(false)
    expect(JSON.stringify(withFalse)).toBe(JSON.stringify(absent))
  })
})

describe('reportHeard', () => {
  it('posts how long the reply was heard to the reply\'s heard route', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true, applied: 'pending' }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const signal = new AbortController().signal
    expect(await reportHeard('c 1', 'm/1', 1234, signal)).toEqual({ ok: true, applied: 'pending' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/v1/conversations/c%201/messages/m%2F1/heard')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ heardMs: 1234 })
    expect(init?.signal).toBe(signal)
  })
})

describe('reportHeardChars', () => {
  it('posts how many characters of a text reply were heard to the reply\'s heard route', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true, applied: 'saved' }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const signal = new AbortController().signal
    expect(await reportHeardChars('c 1', 'm/1', 42, signal)).toEqual({ ok: true, applied: 'saved' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/v1/conversations/c%201/messages/m%2F1/heard')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ heardChars: 42 })
    expect(init?.signal).toBe(signal)
  })
})
