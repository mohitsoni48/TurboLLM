// flow:chef-tool-args-unparseable (chat RP-33, CHEF-C-021, CHEF-C-102): a tool call whose argument text is not valid
// JSON is never shown for approval and never run; the model gets string:chef.tool.args_not_json for it, the reply
// shows it failed with that text, the round's next call still runs and the turn goes on. The base build turns the
// text into `{}` and runs the call (asking approval for generate_image), so these fail there.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import type { ChatTurn, TurnFrame } from '../media/test/test-support/chat-turn'
import { answerApproval, FEATURE_DEADLINE_MS, GENERATE_IMAGE, jobRecord, partJob } from '../media/test/test-support/tool-flow'
import { chefValue } from './test-support/chef-vectors'
import { SearchStub } from './test-support/search-stub'

const UNCLOSED = '{"prompt": "a cat"'
const NOT_JSON_START = (tool: string) => `Error: the arguments of ${tool} are not valid JSON`

/** The first approval the turn asks for, whichever call it names. */
function firstApproval(turn: ChatTurn): Promise<TurnFrame> {
  return turn.waitFor((f) => f.event === 'tool_call' && f.data.status === 'awaiting_approval', 'an approval request', FEATURE_DEADLINE_MS)
}

/** 'asked approval' as soon as the turn asks for one, else 'ended' once it ends. The approval wait rejects when the turn
 *  ends with none, so its rejection defers to the turn's end instead of racing it. */
function approvalOrEnd(turn: ChatTurn): Promise<'asked approval' | 'ended'> {
  const ended = turn.finished().then(() => 'ended' as const)
  return Promise.race([ended, firstApproval(turn).then(() => 'asked approval' as const, () => ended)])
}

function resultText(rig: ChatMediaRig, callId: string): string {
  const result = rig.script.toolResultFor(callId)
  return typeof result === 'string' ? result : JSON.stringify(result)
}

/** Sends the round of an unparseable generate_image call followed by a valid one, then "Done.". */
async function unparseableThenValid(rig: ChatMediaRig, conv: string): Promise<{ turn: ChatTurn; firstAsked: TurnFrame; jobsBefore: string[] }> {
  rig.script.next({ call: GENERATE_IMAGE, argsText: UNCLOSED, id: 'call_bad' }, { call: GENERATE_IMAGE, argsText: '{"prompt": "a dog"}', id: 'call_dog' })
  rig.script.next({ text: 'Done.' })
  const jobsBefore = await rig.jobIds()
  const turn = rig.send(conv, { content: 'draw' })
  const firstAsked = await firstApproval(turn)
  return { turn, firstAsked, jobsBefore }
}

describe('flow:chef-tool-args-unparseable', () => {
  it('CHEF-C-021.1 the unparseable generate_image call shows no approval bar and creates no job; CHEF-C-021.5 the valid call after it reaches approval and, allowed, creates its job', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-021.1' })
    const conv = await rig.conversation()
    const { turn, firstAsked, jobsBefore } = await unparseableThenValid(rig, conv)

    assert.equal(firstAsked.data.id, 'call_dog', 'the first approval asked is the valid call, never the unparseable one')
    assert.deepEqual(await rig.jobIds(), jobsBefore, 'the unparseable call created no job')
    await answerApproval(rig, conv, 'call_dog', GENERATE_IMAGE, 'allow')
    const jobId = await partJob(turn, 'CHEF-C-021.5')
    await turn.finished()

    assert.equal(rig.backend.accepted.length, 1, 'exactly one job: the valid call')
    assert.equal((await jobRecord(rig, jobId)).requested.prompt, 'a dog', "the job is the valid call's")
    assert.equal(turn.named('tool_call').some((f) => f.data.id === 'call_bad' && f.data.status === 'awaiting_approval'), false)
  })

  it('CHEF-C-021.2 the model gets a tool result for the unparseable call starting "Error: the arguments of generate_image are not valid JSON" and quoting the text; CHEF-C-021.7 the model gets its next round and the reply ends "Done."', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-021.2' })
    const conv = await rig.conversation()
    const { turn, firstAsked } = await unparseableThenValid(rig, conv)
    assert.equal(firstAsked.data.id, 'call_dog', 'precondition: the unparseable call asked no approval')
    await answerApproval(rig, conv, 'call_dog', GENERATE_IMAGE, 'allow')
    await turn.finished()

    const result = resultText(rig, 'call_bad')
    assert.ok(result.startsWith(NOT_JSON_START(GENERATE_IMAGE)), `the tool result ${JSON.stringify(result)}`)
    assert.ok(result.endsWith(`Arguments received: ${UNCLOSED}`), 'the result quotes the received text')
    assert.equal(rig.script.requests.length, 2, 'the model got its second round')
    assert.ok(turn.replyText().endsWith('Done.'), `the reply ${JSON.stringify(turn.replyText())} ends with "Done."`)
  })

  it('CHEF-C-021.4 the reply shows the unparseable call failed with the same text: status error on the stream, the error in the stored reply', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-021.4' })
    const conv = await rig.conversation()
    const { turn, firstAsked } = await unparseableThenValid(rig, conv)
    assert.equal(firstAsked.data.id, 'call_dog', 'precondition: the unparseable call asked no approval')
    await answerApproval(rig, conv, 'call_dog', GENERATE_IMAGE, 'allow')
    await turn.finished()

    const shown = turn.named('tool_call').filter((f) => f.data.id === 'call_bad').at(-1)
    assert.equal(shown?.data.status, 'error', 'the stream shows the call failed')
    assert.equal(shown?.data.result, resultText(rig, 'call_bad'), 'with the text the model got')
    const reply = (await rig.messages(conv, 'assistant')).at(-1)
    const stored = reply?.toolCalls?.find((call) => call.id === 'call_bad')
    assert.equal(stored?.error, resultText(rig, 'call_bad'), `the stored reply keeps the call failed (its error) with the text the model got: ${JSON.stringify(stored)}`)
  })

  it('CHEF-C-021.3 argument text longer than value:chef.tool_args.excerpt_chars is quoted cut to that many characters', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-021.3' })
    const conv = await rig.conversation()
    const long = `{"prompt": "${'a'.repeat(300)}`
    rig.script.next({ call: GENERATE_IMAGE, argsText: long, id: 'call_long' })
    rig.script.next({ text: 'Done.' })

    const turn = rig.send(conv, { content: 'long' })
    assert.equal(await approvalOrEnd(turn), 'ended', 'the unparseable call ends the round without asking approval')

    const result = resultText(rig, 'call_long')
    const excerpt = long.slice(0, chefValue('chef.tool_args.excerpt_chars'))
    assert.ok(result.startsWith(NOT_JSON_START(GENERATE_IMAGE)), `the tool result ${JSON.stringify(result.slice(0, 80))}`)
    assert.ok(result.endsWith(`Arguments received: ${excerpt}`), `the quoted text is the first ${excerpt.length} characters`)
  })

  it('CHEF-C-021.6 a web_search call with unparseable arguments runs no search and is answered string:chef.tool.args_not_json', async (t) => {
    const search = await new SearchStub().start()
    t.after(() => search.stop())
    const rig = await ChatMediaRig.boot(t, {
      criterion: 'CHEF-C-021.6',
      autoAllow: true,
      configure: (c) => {
        c.tools.search = { provider: 'searxng', searxngUrl: search.url }
      },
    })
    const conv = await rig.conversation()
    rig.script.next({ call: 'web_search', argsText: '{query: cats}', id: 'call_search' })
    rig.script.next({ text: 'Done.' })

    await rig.send(conv, { content: 'search' }).finished()

    assert.deepEqual(search.queries, [], 'the search stub records no query')
    assert.ok(resultText(rig, 'call_search').startsWith(NOT_JSON_START('web_search')), `the tool result ${JSON.stringify(resultText(rig, 'call_search'))}`)
  })
})
