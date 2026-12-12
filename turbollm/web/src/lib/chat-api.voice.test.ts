// What POST /messages and POST /continue are sent for a voice turn (ADR-501): `voice` appears only when it is true, so
// every other turn's body is what it always was.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { continueConversation, regenerate, sendMessage } from './chat-api'

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockImplementation(async () => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

async function drain(frames: AsyncGenerator<unknown>): Promise<void> {
  for await (const _ of frames) { /* drain */ }
}

const lastBody = (): Record<string, unknown> => JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))

describe('sendMessage voice', () => {
  const send = (voice?: boolean) => sendMessage(
    'c1', 'hello there', new AbortController().signal,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, voice,
  )

  it('is sent as true for a voice turn', async () => {
    await drain(send(true))
    expect(lastBody()).toEqual({ content: 'hello there', voice: true })
  })

  it('is left out when false or absent: the body is byte for byte a typed turn\'s', async () => {
    await drain(send(false))
    const withFalse = JSON.stringify(lastBody())
    await drain(send())
    expect(JSON.stringify(lastBody())).toBe(withFalse)
    expect(lastBody()).toEqual({ content: 'hello there' })
  })
})

describe('continueConversation voice', () => {
  const regenerateReply = (voice?: boolean) => continueConversation(
    'c1', new AbortController().signal, undefined, undefined, undefined, 'a1', undefined, undefined, voice,
  )

  it('is sent as true when the regenerated reply is a voice turn', async () => {
    await drain(regenerateReply(true))
    expect(lastBody()).toEqual({ regenerate: true, messageId: 'a1', voice: true })
  })

  it('is left out when false or absent: the body is byte for byte a typed regenerate\'s', async () => {
    await drain(regenerateReply(false))
    const withFalse = JSON.stringify(lastBody())
    await drain(regenerateReply())
    expect(JSON.stringify(lastBody())).toBe(withFalse)
    expect(lastBody()).toEqual({ regenerate: true, messageId: 'a1' })
  })
})

describe('the non-streaming regenerate helper', () => {
  it('never sends a voice flag', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }))
    await regenerate('c1')
    expect(lastBody()).toEqual({})
  })
})
