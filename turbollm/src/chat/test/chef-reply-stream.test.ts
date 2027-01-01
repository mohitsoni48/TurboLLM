// flow:chef-reply-text-early and flow:chef-channel-reply-after-closer (CHEF-C-031, CHEF-C-032), read on the turn
// stream by the chat client: model-script holds its reply after a short chunk, and the delta (or reasoning) frames
// that chunk released must already be on the stream. The base build holds the first 29 characters and the last
// closer-length characters of reasoning, and drops the text after the channel closer.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import type { ChatTurn } from '../media/test/test-support/chat-turn'

/** How long a released chunk may take to reach the stream while the model holds. */
const RELEASE_DEADLINE_MS = 5_000
const FRAMING = ['<|start|>', '<|channel|>', '<|message|>']

function joined(turn: ChatTurn, event: 'delta' | 'reasoning'): string {
  return turn
    .named(event)
    .map((f) => String(f.data.delta ?? ''))
    .join('')
}

function waitForText(turn: ChatTurn, event: 'delta' | 'reasoning', text: string): Promise<unknown> {
  return turn.waitFor(() => joined(turn, event) === text, `${event} text ${JSON.stringify(text)} while the model holds`, RELEASE_DEADLINE_MS)
}

async function lastReplyText(rig: ChatMediaRig, conv: string): Promise<string> {
  const replies = await rig.messages(conv, 'assistant')
  return replies.at(-1)?.content ?? ''
}

describe('flow:chef-reply-text-early', () => {
  it('CHEF-C-031.1 while model-script holds after "Hello", the turn stream already carries the content "Hello"', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-031.1' })
    const conv = await rig.conversation()
    rig.script.next({ text: 'Hello', hold: true }, { text: ' world' })

    const turn = rig.send(conv, { content: 'hello' })
    await waitForText(turn, 'delta', 'Hello')
    rig.script.releaseHeld()
    await turn.finished()

    assert.equal(turn.replyText(), 'Hello world')
  })

  it('CHEF-C-031.2 "Hi " is shown while held and "<thi" is not; after the release the reasoning is "x" and the reply "Hi y"', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-031.2' })
    const conv = await rig.conversation()
    rig.script.next({ text: 'Hi <thi', hold: true }, { text: 'nk>x</think>y' })

    const turn = rig.send(conv, { content: 'hello' })
    await waitForText(turn, 'delta', 'Hi ')
    assert.equal(joined(turn, 'delta'), 'Hi ', '"<thi" is held')
    rig.script.releaseHeld()
    await turn.finished()

    assert.deepEqual({ reasoning: joined(turn, 'reasoning'), content: joined(turn, 'delta') }, { reasoning: 'x', content: 'Hi y' })
  })

  it('CHEF-C-031.3 while reasoning, a chunk "abc" reaches the stream as reasoning while the model holds', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-031.3' })
    const conv = await rig.conversation()
    rig.script.next({ text: '<think>' }, { text: 'abc', hold: true }, { text: '</think>z' })

    const turn = rig.send(conv, { content: 'hello' })
    await waitForText(turn, 'reasoning', 'abc')
    rig.script.releaseHeld()
    await turn.finished()

    assert.deepEqual({ reasoning: joined(turn, 'reasoning'), content: joined(turn, 'delta') }, { reasoning: 'abc', content: 'z' })
  })
})

describe('flow:chef-channel-reply-after-closer', () => {
  it('CHEF-C-032.5 after the channel closer, "Hello" reaches the stream while the model holds; CHEF-C-032.1 the reply is "Hello there" with reasoning "R"', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-032.1' })
    const conv = await rig.conversation()
    rig.script.next({ text: '<|channel|>analysis<|message|>R<|end|>' }, { text: 'Hello', hold: true }, { text: ' there' })

    const turn = rig.send(conv, { content: 'hello' })
    await waitForText(turn, 'delta', 'Hello')
    rig.script.releaseHeld()
    await turn.finished()

    assert.deepEqual({ reasoning: joined(turn, 'reasoning'), content: joined(turn, 'delta') }, { reasoning: 'R', content: 'Hello there' })
    assert.equal(await lastReplyText(rig, conv), 'Hello there', 'the stored reply text equals the shown text')
  })

  it('CHEF-C-032.4 text before the final marker in one chunk gives the reply "Note F"; CHEF-C-032.7 neither the stream nor the stored text holds framing tags', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-032.4' })
    const conv = await rig.conversation()
    rig.script.next({ text: '<|channel|>analysis<|message|>R<|end|>Note <|start|>assistant<|channel|>final<|message|>F' })

    const turn = await rig.send(conv, { content: 'again' }).finished()
    const stored = await lastReplyText(rig, conv)

    assert.deepEqual({ streamed: joined(turn, 'delta'), stored }, { streamed: 'Note F', stored: 'Note F' })
    for (const tag of FRAMING) assert.equal(stored.includes(tag), false, `the stored reply holds ${tag}`)
  })
})
