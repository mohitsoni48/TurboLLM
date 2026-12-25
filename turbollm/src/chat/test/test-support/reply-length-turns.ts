// Turns and readings the reply length checks share (flow:chef-reply-length-explicit, flow:chef-reply-length-context,
// vector chef_reply_length): the three-request turn of a tool round, a reasoning-only round and the extra pass, and the
// reply length each recorded request asks for.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { type EngineKindDaemon, EXTRA_PASS_PROMPT } from './engine-kind-daemon'
import { plannedExport, plannedModule } from './planned-module'

/** The reply lengths today's title and compaction requests name (auto-title.ts, chat-compaction.ts). */
export const TITLE_LENGTH = 32
export const COMPACTION_LENGTH = 1024
/** Names the context rule may go by in the daemon (seam plan section 0.3); none may appear in a caller it must not
 *  reach. */
export const CONTEXT_RULE_NAMES = /replyLength|fillContext|contextReplyLength|askForContextReplyLength|isShortDefaultEngineKind|shortDefaultReplyLength|MIN_CONTEXT_REPLY_TOKENS/
/** The daemon callers that build their own requests and keep today's (CHEF-C-097.6, CHEF-C-114). */
export const OTHER_CALLERS = { routine: 'routines/chat-runner.ts', extension: 'ext/generation.ts', title: 'chat/auto-title.ts', compaction: 'chat/chat-compaction.ts', memory: 'chat/memory.ts' } as const

/** A daemon source file under `turbollm/src/`. */
export function daemonSource(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), 'utf8')
}

/** The reply length a recorded request body names under `max_tokens` (the key every kind but LiteRT-LM reads), or
 *  null when it names none. */
export function askedLength(body: Record<string, unknown>): number | null {
  return typeof body.max_tokens === 'number' ? body.max_tokens : null
}

/** Scripts a turn of three requests: round 1 calls web_search, round 2 gives only reasoning (so the extra pass runs),
 *  and the extra pass answers "Done.". */
export function scriptToolReasoningExtraPass(daemon: EngineKindDaemon): void {
  daemon.engine.next(
    { steps: [{ call: 'web_search', args: { query: 'fox' } }] },
    { steps: [{ reasoning: 50 }] },
    { steps: [{ text: 'Done.' }] },
  )
}

/** Sends `content` on the three-request turn and returns the reply lengths its requests asked for, in order, after
 *  asserting the turn made exactly those three requests (the last one the extra pass, `tool_choice: "none"`). */
export async function lengthsOfToolTurn(daemon: EngineKindDaemon, convId: string, content: string): Promise<(number | null)[]> {
  const before = daemon.engine.requests.length
  scriptToolReasoningExtraPass(daemon)
  const turn = await daemon.send(convId, content)
  assert.equal(turn.errors.length, 0, `the turn ended without an error: ${JSON.stringify(turn.errors)}`)
  const bodies = daemon.engine.bodies().slice(before)
  assert.equal(bodies.length, 3, `precondition: a tool round, a reasoning-only round and the extra pass (${bodies.length} requests)`)
  assert.equal(bodies[2].tool_choice, 'none', 'precondition: the third request is the extra pass')
  return bodies.map(askedLength)
}

/** Scripts a turn of a web_search round, a reasoning-only round and the extra pass, sends `content` and returns the
 *  three bodies, after asserting the third is the extra pass. */
export async function toolTurnBodies(daemon: EngineKindDaemon, conv: string, content: string): Promise<Record<string, unknown>[]> {
  const from = daemon.engine.requests.length
  daemon.engine.next({ steps: [{ call: 'web_search', args: { query: 'fox' } }] }, { steps: [{ reasoning: 40 }] }, { steps: [{ text: 'Found one.' }] })
  const turn = await daemon.send(conv, content)
  assert.equal(turn.errors.length, 0, `the turn ended without an error: ${JSON.stringify(turn.errors)}`)
  const bodies = daemon.engine.bodies().slice(from)
  assert.equal(bodies.length, 3, `precondition: a tool round, a reasoning-only round and the extra pass (${bodies.length} requests)`)
  assert.equal(bodies[2].tool_choice, 'none', 'precondition: the third request is the extra pass')
  assert.ok(JSON.stringify(bodies[2].messages).includes(EXTRA_PASS_PROMPT), 'precondition: the extra pass holds the added final-answer prompt')
  return bodies
}

type EstimateRequestTokens = (messages: unknown[], tools?: unknown[]) => number

/** The daemon's own rough prompt estimate of a recorded request (checks.md Harness, "prompt estimate"): its messages,
 *  plus its tool definitions, through `estimateRequestTokens`, which seam plan section 0.3 puts in
 *  `src/ext/context-limit.ts` (moved from LiteRT-LM's `messageText`, CHEF-R15-RP-2). */
export async function promptEstimate(body: Record<string, unknown>): Promise<number> {
  const module = await plannedModule<Record<string, unknown>>(new URL('../../../ext/context-limit.ts', import.meta.url), '0.3')
  const estimate = plannedExport<EstimateRequestTokens>(module, 'estimateRequestTokens', '0.3')
  return estimate((body.messages as unknown[]) ?? [], (body.tools as unknown[] | undefined) ?? [])
}

/** The bounds of `chef_reply_length`'s context rule: `value:chef.reply.min_tokens` and `value:chef.reply.max_tokens`. */
export interface ContextRuleBounds {
  minimum: number
  ceiling: number
}

/** `chef_reply_length`'s context rule: the window minus the request's estimate, raised to the minimum, then lowered
 *  to the ceiling (revision 18). */
export async function contextLengthFor(body: Record<string, unknown>, contextWindow: number, bounds: ContextRuleBounds): Promise<number> {
  return Math.min(Math.max(contextWindow - (await promptEstimate(body)), bounds.minimum), bounds.ceiling)
}

/** A user message the daemon's own prompt estimate puts at about `tokens` tokens on its own (checks.md
 *  `$text_estimated_5000`, `$text_estimated_3000`): a sentence repeated until the estimate reaches it. */
export async function textEstimatedAt(tokens: number): Promise<string> {
  const sentence = 'The fox crossed the frozen river at dawn. '
  let text = sentence
  while ((await promptEstimate({ messages: [{ role: 'user', content: text }] })) < tokens) text += sentence
  return text
}

/** Sends a first message in a chat still called "New chat" with titles on, and returns the title request's body. */
export async function titleRequest(daemon: EngineKindDaemon): Promise<Record<string, unknown>> {
  const conv = daemon.conversation({ title: 'New chat' })
  const before = daemon.engine.requests.length
  daemon.engine.next({ steps: [{ text: 'ok' }] }, { steps: [{ text: 'Naming chats' }] })
  await daemon.send(conv, 'name me')
  await daemon.engine.waitForRequests(before + 2)
  const title = daemon.engine.bodies()[before + 1]
  assert.equal(title.stream, false, 'precondition: the request after the turn is the title request')
  return title
}

/** Builds a chat long enough for the context window to compact (a long brief and a short second turn, with usage
 *  reported as a real engine does), compacts it and returns the compaction request's body. */
export async function compactionRequest(daemon: EngineKindDaemon): Promise<Record<string, unknown>> {
  const conv = daemon.conversation()
  daemon.engine.next({ steps: [{ text: 'Noted, that is a long brief.' }], usage: { prompt_tokens: 3000, completion_tokens: 8 } })
  await daemon.send(conv, `Here is the brief. ${'The fox crossed the frozen river at dawn. '.repeat(250)}`)
  daemon.engine.next({ steps: [{ text: 'A short second answer.' }], usage: { prompt_tokens: 3100, completion_tokens: 5 } })
  await daemon.send(conv, 'And a short second question?')
  const before = daemon.engine.requests.length
  daemon.engine.next({ steps: [{ text: 'Summary of the brief.' }] })
  assert.equal(await daemon.compact(conv), 200, 'precondition: the chat was compacted')
  const compaction = daemon.engine.bodies()[before]
  assert.equal(compaction.stream, false, 'precondition: the compaction request')
  return compaction
}
