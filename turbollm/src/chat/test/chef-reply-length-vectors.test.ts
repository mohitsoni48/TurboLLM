// vector chef_reply_length (CHEF-C-096, CHEF-C-097, CHEF-C-114): every case of the vector file. A chat turn case runs
// through the real send route on the engine-kind stub (mlx for a short-default engine, llama-server for one that is
// not, the linked host for `linked_host`) with the case's Settings Max response tokens and chat max tokens, and the
// recorded request asks for the case's rule: the explicit value, the context rule applied to that request's own prompt
// estimate (raised to value:chef.reply.min_tokens, then lowered to value:chef.reply.max_tokens since revision 18), or no
// length. The context rule's arithmetic is checked with the case's own window and estimate against
// `contextReplyLength` of `src/chat/reply-length.ts` (seam plan section 0.3). A title, compaction, routine or
// extension case keeps today's request (rl-014 to rl-016, rl-018).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chefCases, chefValue } from './test-support/chef-vectors'
import { EngineKindDaemon, LINKED_MODEL } from './test-support/engine-kind-daemon'
import { plannedExport, plannedModule } from './test-support/planned-module'
import {
  askedLength,
  COMPACTION_LENGTH,
  CONTEXT_RULE_NAMES,
  compactionRequest,
  contextLengthFor,
  daemonSource,
  OTHER_CALLERS,
  TITLE_LENGTH,
  titleRequest,
} from './test-support/reply-length-turns'

interface ReplyLengthInput {
  request: 'chat_turn' | 'title' | 'compaction' | 'routine' | 'extension'
  engine: { short_default: boolean; linked_host: boolean }
  settings_max: number
  chat_max: number | null
  context_window: number
  prompt_estimate: number
}

interface ReplyLengthExpect {
  rule: 'explicit' | 'context' | 'today'
  max_tokens: number | null
}

const CASES = chefCases<ReplyLengthInput, ReplyLengthExpect>('chef_reply_length')
const MIN_TOKENS = chefValue('chef.reply.min_tokens')
const MAX_TOKENS = chefValue('chef.reply.max_tokens')

type ContextReplyLength = (contextWindow: number, promptEstimate: number) => number

async function contextReplyLength(): Promise<ContextReplyLength> {
  const module = await plannedModule<Record<string, unknown>>(new URL('../reply-length.ts', import.meta.url), '0.3')
  return plannedExport<ContextReplyLength>(module, 'contextReplyLength', '0.3')
}

/** Sends one chat turn as the case sets it up and returns the first body the engine (or the linked host) received. */
async function chatTurnBody(t: Parameters<typeof EngineKindDaemon.boot>[0], input: ReplyLengthInput): Promise<Record<string, unknown>> {
  const kind = input.engine.short_default ? 'mlx' : 'llama-server'
  const daemon = await EngineKindDaemon.boot(t, { kind, contextWindow: input.context_window, settingsMax: input.settings_max })
  const conv = daemon.conversation()
  if (input.chat_max !== null) await daemon.setSampling(conv, { max_tokens: input.chat_max })
  const engine = input.engine.linked_host ? daemon.host : daemon.engine
  engine.next({ steps: [{ text: 'Hello' }] })
  await daemon.send(conv, 'hi', input.engine.linked_host ? { model: LINKED_MODEL } : {})
  assert.ok(engine.requests.length >= 1, `precondition: the turn ran on the ${input.engine.linked_host ? 'linked host' : 'local engine'}`)
  return engine.bodies()[0]
}

/** Today's request of a caller that is not a chat turn: what it names, read through its own entry point or source. */
async function otherRequestKeepsToday(t: Parameters<typeof EngineKindDaemon.boot>[0], input: ReplyLengthInput): Promise<void> {
  if (input.request === 'title') {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: input.context_window, settingsMax: input.settings_max, autoTitles: true })
    assert.equal(askedLength(await titleRequest(daemon)), TITLE_LENGTH)
    return
  }
  if (input.request === 'compaction') {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: 4096, settingsMax: input.settings_max })
    assert.equal(askedLength(await compactionRequest(daemon)), COMPACTION_LENGTH)
    return
  }
  if (input.request !== 'routine' && input.request !== 'extension') throw new Error(`no entry point for request ${input.request}`)
  const caller = OTHER_CALLERS[input.request]
  assert.doesNotMatch(daemonSource(caller), CONTEXT_RULE_NAMES, `${caller} holds no reply length code`)
}

describe('vector chef_reply_length', () => {
  for (const c of CASES) {
    const criterion = c.expect.rule === 'explicit' ? 'CHEF-C-096' : c.input.request === 'chat_turn' && !c.input.engine.linked_host ? 'CHEF-C-097' : 'CHEF-C-114'
    it(`${criterion} vector:chef_reply_length/${c.id} ${c.note}`, async (t) => {
      if (c.input.request !== 'chat_turn') {
        assert.equal(c.expect.rule, 'today', 'precondition: every other request keeps today\'s')
        await otherRequestKeepsToday(t, c.input)
        return
      }
      const body = await chatTurnBody(t, c.input)
      const asked = askedLength(body)
      if (c.expect.rule === 'explicit') assert.equal(asked, c.expect.max_tokens)
      else if (c.expect.rule === 'today') assert.equal(asked, null, 'no reply length is asked')
      else {
        assert.notEqual(asked, null, 'the request names a reply length (the base names none)')
        assert.ok((asked ?? 0) >= MIN_TOKENS && (asked ?? 0) <= MAX_TOKENS, `the request asks for value:chef.reply.min_tokens to value:chef.reply.max_tokens, not ${asked}`)
        assert.equal(asked, await contextLengthFor(body, c.input.context_window, { minimum: MIN_TOKENS, ceiling: MAX_TOKENS }), "the context rule on the request's own prompt estimate")
        assert.equal((await contextReplyLength())(c.input.context_window, c.input.prompt_estimate), c.expect.max_tokens, "the context rule on the case's window and estimate")
      }
    })
  }
})
