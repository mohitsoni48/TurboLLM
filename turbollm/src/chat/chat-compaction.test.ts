// Unit tests for chat-compaction.ts's pure logic (ADR-420). The async LLM-call half
// (compactConversation/maybeAutoCompact) is covered separately in Task 3's tests, which
// inject a fake fetch the same way chat-upstream.request-log.test.ts does — everything
// here is synchronous and needs no engine.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  withCurrentDate, shouldAutoCompact, lastCtxUsage, resolveCompactionCut,
  buildEngineMessages, userTurnContent, VOICE_MESSAGE_PLACEHOLDER, pickCompactionCut, AUTO_COMPACT_THRESHOLD,
  compactConversation, maybeAutoCompact, setAsideFrozenCut,
  buildAudioReplyInstructions, SPOKEN_REPLY_HEAD, SPOKEN_REPLY_PLACEHOLDER, voiceTurnWords,
  INTERRUPTED_MARK, INTERRUPTED_UNANSWERED,
} from './chat-compaction.js'
import type { Conversation, Message } from './db.js'
import type { ChatUpstream } from './chat-upstream.js'
import { ConversationStore } from './db.js'
import { rmSync } from 'node:fs'
import type { Deps } from '../deps.js'
import { tmpDir } from '../test-support/tmp'
import { estimateTokens } from '../ext/context-limit.js'

function makeMsg(role: 'user' | 'assistant', content: string, overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-' + Math.random().toString(36).slice(2),
    convId: 'conv-1', seq: 1, role, content, reasoning: '',
    attachments: [], textAttachments: [], toolCalls: [], stats: {},
    createdAt: '2026-09-09T00:00:00.000Z', variantGroup: null, isActive: true,
    branchOf: null, edited: false,
    ...overrides,
  }
}

function makeConv(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'conv-1', title: 'Test', systemPrompt: '', modelKey: 'm', sampling: {},
    expertMode: false, kind: 'chat', preserveThinking: false,
    createdAt: '2026-09-09T00:00:00.000Z', updatedAt: '2026-09-09T00:00:00.000Z',
    ...overrides,
  }
}

// ── withCurrentDate (moved here from chat-routes.ts, unchanged behavior) ───────────────
// The date line is the machine's LOCAL date, so these tests take local noon on 9 Sep: the instant
// 2026-09-09T12:00:00Z they used is already 10 Sep at UTC+12 and beyond (New Zealand, Fiji, Tonga,
// Kiribati), where all three failed. Local noon is 9 Sep in every zone, and no clock change skips it.

test('withCurrentDate: appends a date line to a non-empty prompt', () => {
  const now = new Date(2026, 8, 9, 12)
  const out = withCurrentDate('Be helpful.', now)
  assert.match(out, /^Be helpful\.\n\nToday's date is 2026-09-09\./)
})

test('withCurrentDate: strips a stale baked-in date line before appending the fresh one', () => {
  const now = new Date(2026, 8, 9, 12)
  const out = withCurrentDate("Today's date is 2026-01-01. Use it only when needed.\n\nBe helpful.", now)
  assert.equal((out.match(/Today's date is/g) ?? []).length, 1)
  assert.match(out, /2026-09-09/)
})

test('withCurrentDate: an empty prompt yields just the date line', () => {
  const now = new Date(2026, 8, 9, 12)
  assert.equal(withCurrentDate('', now), "Today's date is 2026-09-09. Use it only when the request depends on the current date; otherwise ignore it.")
})

// ── shouldAutoCompact ────────────────────────────────────────────────────────────────

test('shouldAutoCompact: false under the 80% threshold', () => {
  assert.equal(shouldAutoCompact(7999, 10000), false)
})

test('shouldAutoCompact: false exactly AT the threshold (strictly greater-than, not >=)', () => {
  assert.equal(shouldAutoCompact(8000, 10000), false)
})

test('shouldAutoCompact: true just over the threshold', () => {
  assert.equal(shouldAutoCompact(8001, 10000), true)
})

test('shouldAutoCompact: false when ctxMax is 0 (no model loaded / unknown window)', () => {
  assert.equal(shouldAutoCompact(999999, 0), false)
})

test('AUTO_COMPACT_THRESHOLD is fixed at 0.8 (ADR-132) — not configurable', () => {
  assert.equal(AUTO_COMPACT_THRESHOLD, 0.8)
})

// ── lastCtxUsage ─────────────────────────────────────────────────────────────────────

test('lastCtxUsage: reads ctxUsed/ctxMax off the LAST assistant message that has them', () => {
  const messages = [
    makeMsg('user', 'hi'),
    makeMsg('assistant', 'hello', { stats: { ctxUsed: 100, ctxMax: 8192 } }),
    makeMsg('user', 'more'),
    makeMsg('assistant', 'reply', { stats: { ctxUsed: 500, ctxMax: 8192 } }),
  ]
  assert.deepEqual(lastCtxUsage(messages), { ctxUsed: 500, ctxMax: 8192 })
})

test('lastCtxUsage: zeros when no assistant message has recorded stats yet', () => {
  assert.deepEqual(lastCtxUsage([makeMsg('user', 'hi')]), { ctxUsed: 0, ctxMax: 0 })
})

test('lastCtxUsage: skips an assistant placeholder row with empty stats (mid-generation)', () => {
  const messages = [
    makeMsg('assistant', 'done', { stats: { ctxUsed: 300, ctxMax: 8192 } }),
    makeMsg('user', 'another'),
    makeMsg('assistant', '', { stats: { aborted: false } }), // fresh placeholder, no ctxUsed yet
  ]
  assert.deepEqual(lastCtxUsage(messages), { ctxUsed: 300, ctxMax: 8192 })
})

// A reply saved with ctxUsed 0 (a send the engine refused before measuring anything, as earlier
// builds wrote it, or one that failed or was stopped before any usage arrived) measured nothing:
// read as "empty", it kept the auto-compaction gate shut for a chat refused for its size.
test('lastCtxUsage: skips a reply recorded with ctxUsed 0, which measured nothing', () => {
  const messages = [
    makeMsg('assistant', 'done', { stats: { ctxUsed: 7500, ctxMax: 8192 } }),
    makeMsg('user', 'another'),
    makeMsg('assistant', '', { stats: { ctxUsed: 0, ctxMax: 8192, aborted: false } }),
  ]
  assert.deepEqual(lastCtxUsage(messages), { ctxUsed: 7500, ctxMax: 8192 })
})

// ── resolveCompactionCut ─────────────────────────────────────────────────────────────

test('resolveCompactionCut: no cut set → summary null, rest is everything', () => {
  const messages = [makeMsg('user', 'a'), makeMsg('assistant', 'b')]
  const conv = makeConv()
  assert.deepEqual(resolveCompactionCut(conv, messages), { summary: null, rest: messages })
})

test('resolveCompactionCut: resolved cut → summary + only messages AFTER the cut', () => {
  const m1 = makeMsg('assistant', 'a'); const m2 = makeMsg('user', 'b'); const m3 = makeMsg('assistant', 'c')
  const conv = makeConv({ compactionSummary: 'earlier stuff', compactionUpToMessageId: m1.id })
  const { summary, rest } = resolveCompactionCut(conv, [m1, m2, m3])
  assert.equal(summary, 'earlier stuff')
  assert.deepEqual(rest.map((m) => m.id), [m2.id, m3.id])
})

test('resolveCompactionCut: UNRESOLVABLE cut (message not in active list) never drops the summary — replays every active message alongside it (ports Code\'s resolveEffectiveHistory fallback, not a lossy one)', () => {
  const m1 = makeMsg('user', 'a'); const m2 = makeMsg('assistant', 'b')
  const conv = makeConv({ compactionSummary: 'earlier stuff', compactionUpToMessageId: 'deleted-msg-id' })
  const { summary, rest } = resolveCompactionCut(conv, [m1, m2])
  assert.equal(summary, 'earlier stuff') // NOT null — the summary is never silently discarded
  assert.deepEqual(rest.map((m) => m.id), [m1.id, m2.id]) // ALL active messages, not a partial cut
})

test('resolveCompactionCut: cut resolves to the LAST active message → empty tail falls back to the full list, not a summary-only prompt (opus-review I-B)', () => {
  const m1 = makeMsg('user', 'a'); const m2 = makeMsg('assistant', 'b')
  // pickCompactionCut never produces this itself, but deleting every message after a real
  // cut can — the cut message is still active, just now last in the list.
  const conv = makeConv({ compactionSummary: 'earlier stuff', compactionUpToMessageId: m2.id })
  const { summary, rest } = resolveCompactionCut(conv, [m1, m2])
  assert.equal(summary, 'earlier stuff')
  assert.deepEqual(rest.map((m) => m.id), [m1.id, m2.id]) // full list, never an empty tail
})

test('resolveCompactionCut: a cut ON a user turn (stored before cuts were aligned) keeps that turn, so the prompt never opens on its reply', () => {
  const u1 = makeMsg('user', 'q1'); const a1 = makeMsg('assistant', 'r1')
  const u2 = makeMsg('user', 'q2'); const a2 = makeMsg('assistant', 'r2'); const u3 = makeMsg('user', 'q3')
  const conv = makeConv({ systemPrompt: '', compactionSummary: 'earlier stuff', compactionUpToMessageId: u2.id })
  const { summary, rest } = resolveCompactionCut(conv, [u1, a1, u2, a2, u3])
  assert.equal(summary, 'earlier stuff')
  assert.deepEqual(rest.map((m) => m.id), [u2.id, a2.id, u3.id])
  assert.deepEqual(buildEngineMessages(conv, [u1, a1, u2, a2, u3]).map((m) => m.role), ['system', 'user', 'assistant', 'user'])
  // A user cut NOT followed by its reply already opens the tail on a user turn: unchanged.
  const lone = makeMsg('user', 'unanswered')
  const conv2 = makeConv({ compactionSummary: 's', compactionUpToMessageId: lone.id })
  assert.deepEqual(resolveCompactionCut(conv2, [u1, a1, lone, u3]).rest.map((m) => m.id), [u3.id])
})

// ── buildEngineMessages ──────────────────────────────────────────────────────────────

test('buildEngineMessages: no cut, no system prompt — plain passthrough', () => {
  const m1 = makeMsg('user', 'hi')
  const conv = makeConv({ systemPrompt: '' })
  const out = buildEngineMessages(conv, [m1])
  assert.deepEqual(out, [{ role: 'user', content: 'hi' }])
})

test('buildEngineMessages: system prompt gets the date-injected treatment', () => {
  const conv = makeConv({ systemPrompt: 'Be nice.' })
  const out = buildEngineMessages(conv, [])
  assert.equal(out.length, 1)
  assert.equal(out[0].role, 'system')
  assert.match(out[0].content as string, /^Be nice\.\n\nToday's date is/)
})

test('buildEngineMessages: with a resolved cut, emits ONE system message (prompt + date + summary) + only the tail', () => {
  const m1 = makeMsg('assistant', 'old'); const m2 = makeMsg('user', 'new')
  const conv = makeConv({ systemPrompt: 'Be nice.', compactionSummary: 'User said old things.', compactionUpToMessageId: m1.id })
  const out = buildEngineMessages(conv, [m1, m2])
  assert.equal(out.length, 2)
  assert.equal(out[0].role, 'system')
  // A second `system` turn is rejected by alternation-enforcing templates (Gemma 2/3, older
  // Mistral), so the summary is folded into the one leading system message, after the date.
  assert.match(out[0].content as string, /^Be nice\.\n\nToday's date is [^\n]+\n\nEarlier conversation summary:\n\nUser said old things\.$/)
  assert.deepEqual(out[1], { role: 'user', content: 'new' })
})

test('buildEngineMessages: a summary with NO system prompt is the one system message on its own (no date line added)', () => {
  const m1 = makeMsg('user', 'old'); const m2 = makeMsg('assistant', 'new'); const m3 = makeMsg('user', 'next')
  const conv = makeConv({ systemPrompt: '', compactionSummary: 'User said old things.', compactionUpToMessageId: m2.id })
  const out = buildEngineMessages(conv, [m1, m2, m3])
  assert.deepEqual(out, [
    { role: 'system', content: 'Earlier conversation summary:\n\nUser said old things.' },
    { role: 'user', content: 'next' },
  ])
})

test('buildEngineMessages: the answered user turn is rebuilt with its images and document text; older turns stay text-only (as POST /messages sends them)', () => {
  const old = makeMsg('user', 'older question', { attachments: ['data:image/png;base64,OLD'], docContext: '[Attached: old.txt]\nold doc' })
  const reply = makeMsg('assistant', 'older answer')
  const answering = makeMsg('user', 'What is in this picture?', { attachments: ['data:image/png;base64,AAAA'], docContext: '[Attached: report.txt]\nQ3 revenue was $4M' })
  const out = buildEngineMessages(makeConv(), [old, reply, answering], answering.id)
  assert.deepEqual(out[0], { role: 'user', content: 'older question' })
  assert.deepEqual(out[2], {
    role: 'user',
    content: [
      { type: 'text', text: '[Attached: report.txt]\nQ3 revenue was $4M\n\nWhat is in this picture?' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    ],
  })
  // An image-only turn: no empty text part, just the image.
  const imageOnly = makeMsg('user', '', { attachments: ['data:image/png;base64,BBBB'] })
  assert.deepEqual(buildEngineMessages(makeConv(), [imageOnly], imageOnly.id)[0].content, [{ type: 'image_url', image_url: { url: 'data:image/png;base64,BBBB' } }])
})

test('buildEngineMessages withholdImages (G-2): each image of the answered turn becomes a text placeholder, its text kept', () => {
  const answering = makeMsg('user', 'What is in these?', { attachments: ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB'] })
  const omitted = { type: 'text', text: '[image omitted: this engine cannot read images]' }
  const out = buildEngineMessages(makeConv(), [answering], answering.id, { withholdImages: true })
  assert.deepEqual(out[0].content, [{ type: 'text', text: 'What is in these?' }, omitted, omitted])
})

test('buildEngineMessages: preserveThinking folds reasoning into an assistant message ONLY for the raw tail, never for the summary', () => {
  const m1 = makeMsg('assistant', 'old reply', { reasoning: 'old thoughts' })
  const m2 = makeMsg('assistant', 'new reply', { reasoning: 'new thoughts' })
  const conv = makeConv({ preserveThinking: true, compactionSummary: 's', compactionUpToMessageId: m1.id })
  const out = buildEngineMessages(conv, [m1, m2])
  const tailMsg = out.find((o) => o.content === '<think>\nnew thoughts\n</think>\n\nnew reply')
  assert.ok(tailMsg, 'expected the tail message\'s reasoning to be folded in')
  assert.ok(!out.some((o) => typeof o.content === 'string' && o.content.includes('old thoughts')))
})

test('buildEngineMessages: for LiteRT-LM, past reasoning goes as the message\'s reasoning_content, not <think> text; off, none', () => {
  // A LiteRT-LM bundle's template mostly puts the content in verbatim (Qwen3-0.6B's, Gemma's), so the fold put every
  // past turn's reasoning into a 4096-token context; LFM2.5's reads reasoning_content and applies its own
  // preserve_thinking.
  const u1 = makeMsg('user', 'q1')
  const a1 = makeMsg('assistant', 'Paris', { reasoning: 'The capital of France is Paris.' })
  const u2 = makeMsg('user', 'q2')
  const out = buildEngineMessages(makeConv({ preserveThinking: true }), [u1, a1, u2], undefined, { reasoningField: true })
  assert.deepEqual(out[1], { role: 'assistant', content: 'Paris', reasoning_content: 'The capital of France is Paris.' })
  assert.ok(!out.some((o) => typeof o.content === 'string' && o.content.includes('<think>')))
  // Preserve thinking off: no reasoning, either way, as before.
  assert.deepEqual(buildEngineMessages(makeConv({ preserveThinking: false }), [u1, a1, u2], undefined, { reasoningField: true })[1], { role: 'assistant', content: 'Paris' })
  // Every other engine (and a linked host's) keeps the fold.
  assert.equal(buildEngineMessages(makeConv({ preserveThinking: true }), [u1, a1, u2])[1].content, '<think>\nThe capital of France is Paris.\n</think>\n\nParis')
})

// ── pickCompactionCut ────────────────────────────────────────────────────────────────

test('pickCompactionCut: returns null when there are too few messages to bother', () => {
  const messages = [makeMsg('user', 'a'), makeMsg('assistant', 'b')]
  assert.equal(pickCompactionCut(messages, 8192), null)
})

test('pickCompactionCut: always keeps at least the last message in the tail, even if it alone exceeds budget', () => {
  const big = 'x'.repeat(100_000)
  const messages = [makeMsg('user', 'a'), makeMsg('assistant', 'b'), makeMsg('user', 'c'), makeMsg('assistant', big)]
  const picked = pickCompactionCut(messages, 100) // tiny budget
  assert.ok(picked)
  // The huge last reply stays, along with the user turn it answers — the tail must open on a
  // user turn (see the next test), so the tail widens back to it rather than start mid-pair.
  assert.equal(picked!.toSummarize.length, 2)
  assert.equal(picked!.cutMessageId, messages[1].id)
})

test('pickCompactionCut: the kept tail always opens on a user turn — the cut moves forward past an assistant reply', () => {
  // Budget room for the last three messages (assistant, user, assistant): a tail opening on that
  // assistant would follow the system message directly, which Gemma-style templates reject.
  const messages = Array.from({ length: 8 }, (_, i) => makeMsg(i % 2 === 0 ? 'user' : 'assistant', 'y'.repeat(100)))
  const picked = pickCompactionCut(messages, 650)
  assert.ok(picked)
  const tail = messages.slice(picked!.toSummarize.length)
  assert.equal(tail[0].role, 'user')
  assert.equal(picked!.cutMessageId, messages[5].id)
  assert.equal(tail.length, 2)
})

test('pickCompactionCut: cutMessageId is the LAST message being summarized, and toSummarize+tail cover everything with no gap or overlap', () => {
  const messages = Array.from({ length: 10 }, (_, i) => makeMsg(i % 2 === 0 ? 'user' : 'assistant', `message number ${i} with some real content`))
  // ctxMax=100 (not a larger, "rounder" number): these 10 fixture messages total ~145
  // estimated tokens, and a keepBudget any looser than this would fit the WHOLE pool inside
  // the tail, making pickCompactionCut return null instead of a real partial cut — which is
  // exactly what this test needs to exist to check the partition math on.
  const picked = pickCompactionCut(messages, 100)
  assert.ok(picked)
  const cutIdx = messages.findIndex((m) => m.id === picked!.cutMessageId)
  assert.equal(picked!.toSummarize.length, cutIdx + 1)
  assert.deepEqual(picked!.toSummarize.map((m) => m.id), messages.slice(0, cutIdx + 1).map((m) => m.id))
})

test('pickCompactionCut: returns null when the whole pool already fits the tail budget (nothing worth cutting)', () => {
  const messages = [makeMsg('user', 'a'), makeMsg('assistant', 'b'), makeMsg('user', 'c'), makeMsg('assistant', 'd')]
  assert.equal(pickCompactionCut(messages, 1_000_000), null)
})

// ── pickCompactionCut: realCtxUsed calibration ──────────────────────────────────────────
// Root cause of "many chats give an error/nothing_to_compact when trying to compact"
// (live-reported 2026-09-12): estimateTokens (context-limit.ts) is deliberately calibrated
// to UNDER-estimate — its own comment explains why, for its actual purpose of a permissive
// pre-flight "will this fit" check. Reused here as an absolute measure against ctxMax, that
// same under-estimate means a conversation the ENGINE itself reports as most of the way to
// its limit can still read as "comfortably fits, nothing worth cutting." Confirmed live
// against a real 60-message, zero-attachment conversation: raw estimate 70,093 tokens vs.
// the engine's own reported 124,517 — off by 1.78x with no images involved at all.

test('pickCompactionCut: realCtxUsed calibrates the estimate so a genuinely near-full conversation is not silently skipped', () => {
  // Six ~130-char messages: the raw char-based estimate (~241 tokens) comfortably fits a
  // 2000-token ctxMax's 300-token tail budget, so the UNCALIBRATED estimate finds nothing to
  // compact — even though the same messages, per the engine's own accounting, use far more
  // real context than their character count implies (chat-template overhead, tokenizer
  // efficiency, or non-text content estimateTokens can't see).
  const content = 'x'.repeat(130)
  const messages = Array.from({ length: 6 }, (_, i) => makeMsg(i % 2 === 0 ? 'user' : 'assistant', content))
  assert.equal(pickCompactionCut(messages, 2000), null) // uncalibrated: the exact bug

  const picked = pickCompactionCut(messages, 2000, 1600) // engine's real ctxUsed, far above the raw estimate
  assert.ok(picked, 'a real cut should be found once calibrated against the engine\'s own reported usage')
  assert.ok(picked!.toSummarize.length > 0 && picked!.toSummarize.length < messages.length)
})

test('pickCompactionCut: an extreme realCtxUsed is clamped, not applied verbatim, but still always keeps at least the last message', () => {
  const content = 'x'.repeat(200)
  const messages = Array.from({ length: 6 }, (_, i) => makeMsg(i % 2 === 0 ? 'user' : 'assistant', content))
  // A wildly implausible ratio (a single-data-point noise case) must not push the cut to a
  // degenerate place — the clamp caps the scale, and the "always keep the last message"
  // rule from the uncalibrated version still holds on top of it.
  const picked = pickCompactionCut(messages, 100, 1_000_000)
  assert.ok(picked)
  // The last message plus the user turn that opens the tail.
  assert.equal(picked!.toSummarize.length, messages.length - 2)
})

test('pickCompactionCut: a tiny pool ignores realCtxUsed — not enough text for the ratio to mean anything', () => {
  const messages = [makeMsg('user', 'hi'), makeMsg('assistant', 'hey'), makeMsg('user', 'sup'), makeMsg('assistant', 'yo')]
  assert.equal(pickCompactionCut(messages, 2000, 999_999), null)
})

// ── pickCompactionCut: preserveThinking's reasoning fold must count toward sizing ──────
// Second live-reported factor (2026-09-12, same investigation as the calibration fix above):
// a real preserveThinking conversation's reasoning fields ran 2-3x longer than their visible
// content, and buildEngineMessages resends that reasoning as part of the tail (GitHub #52) —
// but the sizing estimate only ever looked at `content`. Content-only, that conversation's
// true prompt size looked like a 9.8x under-estimate (clamped to a degenerate 4x); counting
// the reasoning fold brought the SAME conversation to a real, unclamped 2.98x. Ignoring
// `preserveThinking` here doesn't just misestimate the tail's absolute size, it can pick the
// wrong cut point entirely, since a badly under-counted tail looks artificially cheap to keep.

test('pickCompactionCut: preserveThinking makes the sizing estimate count reasoning, not just content, changing which messages make the cut', () => {
  const messages = Array.from({ length: 8 }, (_, i) =>
    i % 2 === 0
      ? makeMsg('user', 'ok continue')
      : makeMsg('assistant', 'x'.repeat(200), { reasoning: 'y'.repeat(460) }),
  )
  // Sized so the content-only tail holds two user/assistant pairs: the tail now always opens on
  // a user turn, which rounds both cuts to a pair boundary, and a smaller window rounded the
  // two estimates onto the same cut.
  const ctxMax = 4000
  const realCtxUsed = 3200 // the engine's real prompt size, reasoning included

  const withoutReasoning = pickCompactionCut(messages, ctxMax, realCtxUsed, false)
  const withReasoning = pickCompactionCut(messages, ctxMax, realCtxUsed, true)
  assert.ok(withoutReasoning && withReasoning)
  // Content-only, the tail looks artificially small (each assistant message's true prompt
  // cost is hidden), so it keeps too much in the "already fits" tail. Counting reasoning
  // recognizes the tail is really much bigger and correctly summarizes more of the pool.
  assert.ok(
    withReasoning!.toSummarize.length > withoutReasoning!.toSummarize.length,
    `expected preserveThinking=true to cut more (got ${withReasoning!.toSummarize.length} vs ${withoutReasoning!.toSummarize.length})`,
  )
})

test('pickCompactionCut: preserveThinking defaults to false — a caller that omits it gets the unchanged content-only estimate', () => {
  const messages = Array.from({ length: 8 }, (_, i) =>
    i % 2 === 0
      ? makeMsg('user', 'ok continue')
      : makeMsg('assistant', 'x'.repeat(200), { reasoning: 'y'.repeat(460) }),
  )
  const withDefault = pickCompactionCut(messages, 2000, 1600)
  const withExplicitFalse = pickCompactionCut(messages, 2000, 1600, false)
  assert.deepEqual(withDefault, withExplicitFalse)
})

// ── compactConversation / maybeAutoCompact ──────────────────────────────────────────────

function makeTmpRoot(): string {
  return tmpDir('turbollm-chat-compaction-test-')
}

/** Same shape as chat-upstream.request-log.test.ts's own jsonFetch — a fake fetchImpl that
 *  answers the ONE outbound chat-completions call callChatUpstream makes, so
 *  compactConversation never touches a real network or a real engine. */
function jsonFetch(payload: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch
}

// resolveChatUpstream's LOCAL branch (chat-upstream.ts:87-104, the path taken whenever no
// requestedModel is passed — every call in this file) reads d.manager.status()/.target()/
// .currentOpts() and d.registry.active(), none of which the DB-only stub used elsewhere in
// this file provides. Mirrors chat-routes.persist.test.ts's own mkHarness() stub for exactly
// these fields — verified against that file rather than guessed. `ctxMax` is a parameter
// (default 8192) rather than hardcoded because several tests below need it deliberately
// SMALL — pickCompactionCut's tail budget is ~40% of it, and with the default 8192 every
// short fixture conversation in this file fits entirely inside that budget, making
// pickCompactionCut return null (nothing worth cutting) instead of exercising a real cut.
function fakeDeps(db: ConversationStore, ctxMax = 8192): Deps {
  return {
    db,
    store: { snapshot: () => ({ requestLog: { enabled: false } }), read: () => ({ requestLog: { enabled: false } }) },
    gate: undefined,
    modelRouter: { resolveRemoteTarget: () => undefined },
    scanner: { get: () => undefined },
    registry: { active: () => ({ kind: 'llama.cpp', id: 'e1', capabilities: {} }) },
    manager: {
      status: () => ({ state: 'running', model: { key: 'm', name: 'Test Model', ctx: ctxMax } }),
      target: () => 'http://127.0.0.1:8081',
      currentOpts: () => null,
    },
  } as unknown as Deps
}

/** What a turn route hands down: the upstream it ALREADY resolved for this turn. Mirrors what
 *  fakeDeps's fake local engine reports, so the local-path tests below behave exactly as they
 *  did when compactConversation re-resolved it internally. `ctxMax` must match the fakeDeps
 *  ctxMax used alongside it — pickCompactionCut now sizes the tail against the PASSED
 *  upstream's window, not d.manager's. */
function localUpstream(ctxMax = 8192): ChatUpstream {
  return { modelField: 'm', modelName: 'Test Model', ctxMax, target: 'http://127.0.0.1:8081' }
}

/** A linked-host upstream, shaped exactly as resolveChatUpstream's REMOTE branch builds one
 *  (chat-upstream.ts): unqualified modelField, the host's advertised ctx, and a RemoteTarget.
 *  `target` is empty — nothing may build a local URL from a remote turn. */
function remoteUpstream(ctxMax = 200): ChatUpstream {
  return {
    modelField: 'Qwen3-30B-A3B',
    modelName: 'Qwen3 30B A3B (rig)',
    ctxMax,
    remote: { linkId: 'link-rig', baseUrl: 'https://rig.example', token: 'link-token-abc', modelKey: 'Qwen3-30B-A3B' },
    target: '',
  }
}

/** Deps with NO usable local engine — every local-resolution dependency throws on contact.
 *  This is the whole point: `resolveChatUpstream`'s local branch calls `d.manager.status()`
 *  first thing, so any code path that re-resolves instead of using the upstream it was handed
 *  fails loudly here instead of silently summarizing a Turbo Link chat on this machine's model
 *  (or throwing model_not_loaded forever, which is what shipped before this fix). */
function noLocalEngineDeps(db: ConversationStore): Deps {
  const boom = (): never => { throw new Error('local engine resolution must not happen when an upstream was passed in') }
  return {
    db,
    store: { snapshot: () => ({ requestLog: { enabled: false } }), read: () => ({ requestLog: { enabled: false } }) },
    gate: undefined,
    modelRouter: { resolveRemoteTarget: boom },
    scanner: { get: () => undefined },
    registry: { active: boom },
    manager: { status: boom, target: boom, currentOpts: boom },
  } as unknown as Deps
}

test('compactConversation: summarizes the older pool, leaves a raw tail, and persists the cut', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with enough real content to count as real tokens`)
    const fetchImpl = jsonFetch({ choices: [{ message: { content: 'The user and assistant exchanged eight messages about testing.' } }] })
    // ctxMax deliberately small (200, via fakeDeps's second param): pickCompactionCut's tail
    // budget is ~40% of ctxMax, and these 8 short fixture messages would ALL fit inside the
    // tail budget of the default 8192 — meaning pickCompactionCut would return null and this
    // test would get nothing_to_compact instead of a real compaction. A small ctxMax forces a
    // genuine cut, exercising the real code path this test is named for.
    const result = await compactConversation(fakeDeps(db, 200), conv.id, { fetchImpl })
    assert.equal(result.summary, 'The user and assistant exchanged eight messages about testing.')
    assert.ok(result.tokensBefore > 0)
    const updated = db.getConversation(conv.id)!
    assert.equal(updated.compactionSummary, result.summary)
    assert.equal(updated.compactionUpToMessageId, result.upToMessageId)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('compactConversation: uses the last message\'s real ctxUsed to calibrate the cut, succeeding where the raw char estimate alone would report nothing_to_compact', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    // 8 messages of 100 chars each: their raw char-based estimate (~256 tokens) fits
    // comfortably inside a ctxMax=2000 pool's 300-token tail budget on its own — so WITHOUT
    // a real ctxUsed, this reports nothing_to_compact (proven by the sibling test below,
    // same fixture, no stats). Recording the last assistant message's real ctxUsed at 1600
    // (matching the "engine reports far more real usage than the char count implies" case
    // this whole fix exists for) must turn that into a genuine compaction.
    const content = 'x'.repeat(100)
    for (let i = 0; i < 7; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', content)
    db.addMessage(conv.id, 'assistant', content, { stats: { ctxUsed: 1600, ctxMax: 2000 } })
    const fetchImpl = jsonFetch({ choices: [{ message: { content: 'Summary of the exchange.' } }] })
    const result = await compactConversation(fakeDeps(db, 2000), conv.id, { fetchImpl })
    assert.equal(result.summary, 'Summary of the exchange.')
    assert.ok(result.tokensBefore > 0)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('compactConversation: with preserveThinking on, the reasoning fold must be counted or a real near-full conversation still reports nothing_to_compact', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model', preserveThinking: true })
    for (let i = 0; i < 7; i++) {
      db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', i % 2 === 0 ? 'ok continue' : 'x'.repeat(200), i % 2 === 0 ? {} : { reasoning: 'y'.repeat(460) })
    }
    // Content alone (even calibrated) is nowhere near this conversation's real size — only
    // counting the reasoning fold (GitHub #52) that preserveThinking resends explains it.
    db.addMessage(conv.id, 'assistant', 'x'.repeat(200), { reasoning: 'y'.repeat(460), stats: { ctxUsed: 1600, ctxMax: 2000 } })
    const fetchImpl = jsonFetch({ choices: [{ message: { content: 'Summary of the exchange.' } }] })
    const result = await compactConversation(fakeDeps(db, 2000), conv.id, { fetchImpl })
    assert.equal(result.summary, 'Summary of the exchange.')
    assert.ok(result.tokensBefore > 0)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('compactConversation: the SAME fixture as above but with no recorded ctxUsed reports nothing_to_compact — isolates that the fix above is really about calibration, not the fixture size', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    const content = 'x'.repeat(100)
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', content)
    await assert.rejects(
      () => compactConversation(fakeDeps(db, 2000), conv.id, { fetchImpl: jsonFetch({}) }),
      /nothing_to_compact/,
    )
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('compactConversation: throws nothing_to_compact for a conversation too short to bother', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    db.addMessage(conv.id, 'user', 'hi')
    const fetchImpl = jsonFetch({ choices: [{ message: { content: 'irrelevant' } }] })
    await assert.rejects(() => compactConversation(fakeDeps(db), conv.id, { fetchImpl }), /nothing_to_compact/)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('compactConversation: a SECOND compaction compounds from the first cut, re-summarizing only the newly-uncovered pool', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    const msgs = Array.from({ length: 8 }, (_, i) => db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `first batch message ${i} with real content`))
    db.setConversationCompaction(conv.id, { summary: 'FIRST SUMMARY', upToMessageId: msgs[3].id, tokensBefore: 50 })
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `second batch message ${i} with real content too`)

    let capturedBody: string | undefined
    const fetchImpl: typeof fetch = (async (_url, init) => {
      capturedBody = init?.body as string
      return new Response(JSON.stringify({ choices: [{ message: { content: 'SECOND SUMMARY' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    const result = await compactConversation(fakeDeps(db, 200), conv.id, { fetchImpl }) // small ctx — see the first compactConversation test's comment for why
    assert.equal(result.summary, 'SECOND SUMMARY')
    // The prompt sent to the model must have seeded the OLD summary as context, not just
    // re-summarized from scratch — otherwise a compounding compaction quietly loses
    // everything before the first cut.
    assert.ok(capturedBody?.includes('FIRST SUMMARY'))
    // And it must NOT include the first batch's raw message text — that's already covered
    // by FIRST SUMMARY, and re-including it would defeat the point of compounding.
    assert.ok(!capturedBody?.includes('first batch message 0'))
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('compactConversation: throws for a nonexistent conversation', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    await assert.rejects(() => compactConversation(fakeDeps(db), 'does-not-exist'), /not_found/)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('maybeAutoCompact: no-op (no events, no DB change) when under threshold', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    db.addMessage(conv.id, 'assistant', 'reply', { stats: { ctxUsed: 100, ctxMax: 8192 } })
    const events: string[] = []
    const fresh = db.getConversation(conv.id, true)!
    // upstream + signal are what the turn route hands down (it has both already). A never-
    // aborted controller stands in for "the user did not press Stop" in every test here
    // except the abort test further down, which uses a real one.
    await maybeAutoCompact(fakeDeps(db), conv.id, fresh, localUpstream(), new AbortController().signal, async (phase) => { events.push(phase) })
    assert.deepEqual(events, [])
    assert.equal(db.getConversation(conv.id)!.compactionSummary, undefined)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('maybeAutoCompact: fires start/end events, actually compacts, and the conv object is mutated in place when over the 80% threshold', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with real content`)
    db.addMessage(conv.id, 'assistant', 'reply', { stats: { ctxUsed: 9000, ctxMax: 10000 } })
    const events: string[] = []
    const fresh = db.getConversation(conv.id, true)!
    const fetchImpl = jsonFetch({ choices: [{ message: { content: 'Summary text.' } }] })
    // Small ctx (200), same reason as the compactConversation tests above — the 8 fixture
    // messages must NOT all fit inside pickCompactionCut's tail budget, or this test would
    // silently degrade to exercising the no-op-because-nothing_to_compact path instead of a
    // real compaction, while still passing on its events-only assertion.
    const d = fakeDeps(db, 200)
    await maybeAutoCompact(d, conv.id, fresh, localUpstream(200), new AbortController().signal, async (phase) => { events.push(phase) }, { fetchImpl })
    assert.deepEqual(events, ['start', 'end'])
    // The two assertions that actually distinguish "compacted" from "silently no-op'd":
    assert.equal(db.getConversation(conv.id)!.compactionSummary, 'Summary text.')
    assert.equal(fresh.compactionSummary, 'Summary text.') // mutated in place, per maybeAutoCompact's own doc comment
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('maybeAutoCompact: a rejecting emitCompactionEvent callback does not crash the function or block the actual compaction', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with real content`)
    db.addMessage(conv.id, 'assistant', 'reply', { stats: { ctxUsed: 9000, ctxMax: 10000 } })
    const fresh = db.getConversation(conv.id, true)!
    // Small ctx again — same reason as the other maybeAutoCompact tests: needs a real cut so
    // compactConversation actually runs (and writes to the DB) rather than short-circuiting.
    const d = fakeDeps(db, 200)
    const fetchImpl = jsonFetch({ choices: [{ message: { content: 'Summary text.' } }] })
    // The real caller (a later task) wires this to stream.writeSSE, which can reject on a
    // disconnected client — simulate that here.
    const rejectingEmit = async () => { throw new Error('client disconnected') }
    await assert.doesNotReject(() => maybeAutoCompact(d, conv.id, fresh, localUpstream(200), new AbortController().signal, rejectingEmit, { fetchImpl }))
    // The actual compaction must still have happened despite the emit failures.
    assert.equal(db.getConversation(conv.id)!.compactionSummary, 'Summary text.')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('maybeAutoCompact: a failed summarization call is swallowed — the turn is never blocked (same best-effort contract as autoTitle)', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with real content`)
    db.addMessage(conv.id, 'assistant', 'reply', { stats: { ctxUsed: 9000, ctxMax: 10000 } })
    const events: string[] = []
    const fresh = db.getConversation(conv.id, true)!
    // Small ctx again — this test needs pickCompactionCut to succeed and callChatUpstream to
    // be the thing that actually fails (HTTP 500), not nothing_to_compact short-circuiting
    // before the network call is ever made.
    const d = fakeDeps(db, 200)
    const fetchImpl = jsonFetch({}, 500)
    await assert.doesNotReject(() => maybeAutoCompact(d, conv.id, fresh, localUpstream(200), new AbortController().signal, async (phase) => { events.push(phase) }, { fetchImpl }))
    assert.deepEqual(events, ['start', 'end']) // still brackets the attempt even though it failed
    assert.equal(db.getConversation(conv.id)!.compactionSummary, undefined) // nothing persisted
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

// ── Turbo Link: the passed-in upstream is the one that runs (final-review I-1) ───────────
//
// Every test above this point runs against fakeDeps, whose `modelRouter.resolveRemoteTarget`
// returns undefined — so until these two tests existed, nothing in this branch ever exercised
// a REMOTE upstream, which is exactly how "compaction silently re-resolves the local engine"
// survived eight clean task reviews. The proof shape here is deliberate: the Deps stub has no
// working local engine at all, so a re-resolution cannot quietly succeed and pass anyway.

test('compactConversation: an explicitly-passed REMOTE upstream is used verbatim — the summarization goes to the linked host and the local engine is never consulted', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'rig/Qwen3-30B-A3B' })
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with enough real content to count as real tokens`)

    let calledUrl: string | undefined
    let calledBody: string | undefined
    let authHeader: string | null | undefined
    const fetchImpl: typeof fetch = (async (url: unknown, init: RequestInit | undefined) => {
      calledUrl = String(url)
      calledBody = init?.body as string
      // link-proxy.ts's linkHeaders() builds a real Headers instance and proxyStream spreads
      // the init through unchanged, so this is a Headers, not a plain object.
      authHeader = (init?.headers as Headers | undefined)?.get('X-TurboLLM-Auth') ?? null
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Remote summary.' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch

    // noLocalEngineDeps throws from manager/registry/modelRouter — so this can only succeed if
    // the passed-in upstream was used INSTEAD of a fresh (always-local) resolution.
    const result = await compactConversation(noLocalEngineDeps(db), conv.id, { upstream: remoteUpstream(200), fetchImpl })

    assert.equal(result.summary, 'Remote summary.')
    // Went out over the Turbo Link façade (link-proxy.ts's buildUpstream), not a local engine URL.
    assert.equal(calledUrl, 'https://rig.example/api/link/v1/chat/completions')
    assert.equal(authHeader, 'link-token-abc') // ...carrying the link token, i.e. the real remote transport
    // ...and asked for the HOST's model, not whatever this machine has loaded.
    assert.equal((JSON.parse(calledBody!) as { model: string }).model, 'Qwen3-30B-A3B')
    // The cut persists exactly as it does on the local path.
    const updated = db.getConversation(conv.id)!
    assert.equal(updated.compactionSummary, 'Remote summary.')
    assert.equal(updated.compactionUpToMessageId, result.upToMessageId)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('maybeAutoCompact: hands the upstream it was given straight through — a Turbo Link turn auto-compacts on its own host, never re-resolving locally', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'rig/Qwen3-30B-A3B' })
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with real content`)
    db.addMessage(conv.id, 'assistant', 'reply', { stats: { ctxUsed: 9000, ctxMax: 10000 } })
    const fresh = db.getConversation(conv.id, true)!

    let calledUrl: string | undefined
    const fetchImpl: typeof fetch = (async (url: unknown) => {
      calledUrl = String(url)
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Remote summary.' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch

    const d = noLocalEngineDeps(db)
    await maybeAutoCompact(d, conv.id, fresh, remoteUpstream(200), new AbortController().signal, async () => {}, { fetchImpl })

    assert.equal(calledUrl, 'https://rig.example/api/link/v1/chat/completions')
    // maybeAutoCompact swallows every failure, so the DB write is the only honest proof it did
    // not fall through to the local path (which would have thrown and been silently absorbed).
    assert.equal(db.getConversation(conv.id)!.compactionSummary, 'Remote summary.')
    assert.equal(fresh.compactionSummary, 'Remote summary.')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

// ── the turn's Stop reaches both halves of the wait (final-review I-3) ───────────────────

test('compactConversation: the gate acquire carries the caller\'s abort signal and a bounded timeout, and the slot is always released', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with real content`)
    const acquired: Array<{ priority: string; opts?: { signal?: AbortSignal; timeoutMs?: number } }> = []
    let releases = 0
    // fakeDeps sets `gate: undefined`, so no test used to reach the acquire at all — this stub
    // is what makes the acquire's arguments observable.
    const d = fakeDeps(db, 200)
    ;(d as unknown as { gate: unknown }).gate = {
      acquire: async (priority: 'fg' | 'bg', opts?: { signal?: AbortSignal; timeoutMs?: number }) => {
        acquired.push({ priority, opts })
        return () => { releases++ }
      },
    }
    const ac = new AbortController()
    await compactConversation(d, conv.id, { upstream: localUpstream(200), signal: ac.signal, fetchImpl: jsonFetch({ choices: [{ message: { content: 'Summary text.' } }] }) })

    assert.equal(acquired.length, 1)
    assert.equal(acquired[0].priority, 'bg')          // never fg — compaction is background work
    assert.equal(acquired[0].opts?.signal, ac.signal) // Stop can give up on a queued wait
    assert.equal(acquired[0].opts?.timeoutMs, 60_000) // NOT gate.ts's 180s default
    assert.equal(releases, 1)                         // released even though the call succeeded through a finally
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('compactConversation: an aborted caller signal reaches the summarization call itself, and nothing is persisted', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    for (let i = 0; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with real content`)
    // A real fetch rejects on an aborted signal; the fakes elsewhere in this file ignore it, so
    // this one checks it explicitly — that check IS the assertion.
    const fetchImpl: typeof fetch = (async (_url: unknown, init: RequestInit | undefined) => {
      if ((init?.signal as AbortSignal | undefined)?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
      return new Response(JSON.stringify({ choices: [{ message: { content: 'should never be reached' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ac = new AbortController()
    ac.abort()
    await assert.rejects(() => compactConversation(fakeDeps(db, 200), conv.id, { upstream: localUpstream(200), signal: ac.signal, fetchImpl }))
    assert.equal(db.getConversation(conv.id)!.compactionSummary, undefined)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

// ── Compaction and voice clips ───────────────────────────────────────────────────────────

test('pickCompactionCut: voice clips count toward the cut for a model that hears them, and not for one that does not', () => {
  const messages = Array.from({ length: 8 }, (_, i) => (i % 2 === 0 ? makeMsg('user', '', { attachments: [CLIP_REF] }) : makeMsg('assistant', 'ok')))
  // By their words alone, eight nearly empty messages fit any tail: sized that way, a conversation held by voice
  // was never cut, though a hearing model is sent every one of its clips again on each turn.
  assert.equal(pickCompactionCut(messages, 2000, undefined, false, false), null)
  assert.equal(pickCompactionCut(messages, 2000), null)
  const picked = pickCompactionCut(messages, 2000, undefined, false, true)
  assert.ok(picked)
  assert.equal(picked!.toSummarize.length, 6)
  assert.ok(picked!.tokensBefore >= 900, `three clips' worth, got ${picked!.tokensBefore}`)
})

test('compactConversation: a voice-only turn is named in the summary\'s transcript, not left an empty line', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    db.addMessage(conv.id, 'user', '', { attachments: [CLIP_REF] })
    for (let i = 1; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with enough real content to count as real tokens`)
    const prompts: string[] = []
    await compactConversation(fakeDeps(db, 200), conv.id, { fetchImpl: recordingFetch(prompts) })
    assert.equal(prompts.length, 1)
    assert.ok(prompts[0].includes(`User: ${VOICE_MESSAGE_PLACEHOLDER}`), prompts[0].slice(0, 400))
    assert.ok(!/User: (\\n|$)/.test(prompts[0]))
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

// ── Compaction fixes: the turn's snapshot, an already-applied compaction, a frozen cut ────

/** A fake summarizer that records every summarization prompt it is sent. */
function recordingFetch(prompts: string[]): typeof fetch {
  return (async (_url: unknown, init: RequestInit | undefined) => {
    prompts.push(String(init?.body ?? ''))
    return new Response(JSON.stringify({ choices: [{ message: { content: `SUMMARY ${prompts.length}` } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
}

test('maybeAutoCompact: compacts the caller\'s snapshot — the user message this turn just inserted is never summarized', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const ctxMax = 8192
    const conv = db.createConversation({ title: 'T', systemPrompt: 'sys' })
    for (let i = 0; i < 19; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `m${i} ` + 'x'.repeat(1000))
    db.addMessage(conv.id, 'assistant', 'last', { stats: { ctxUsed: 6800, ctxMax } })
    // POST /messages order: snapshot, then this turn's user row + placeholder, then maybeAutoCompact.
    const snapshot = db.getConversation(conv.id, true)!
    const current = db.addMessage(conv.id, 'user', 'PASTED DOC ' + 'y'.repeat(5000))
    db.addMessage(conv.id, 'assistant', '', { stats: { aborted: false } })
    const prompts: string[] = []
    await maybeAutoCompact(fakeDeps(db, ctxMax), conv.id, snapshot, localUpstream(ctxMax), new AbortController().signal, async () => {}, { fetchImpl: recordingFetch(prompts) })
    assert.equal(prompts.length, 1)
    assert.ok(!prompts[0].includes('PASTED DOC'), 'the current turn\'s own message must not be summarized')
    const cut = db.getConversation(conv.id)!.compactionUpToMessageId
    assert.notEqual(cut, current.id)
    assert.ok(snapshot.messages!.some((m) => m.id === cut), 'the cut must resolve inside the snapshot this turn builds from')
    // ...so this turn's prompt really is compacted: one system message, then a tail opening on a user turn.
    const engine = buildEngineMessages(snapshot, snapshot.messages!)
    assert.equal(engine.filter((m) => m.role === 'system').length, 1)
    assert.match(engine[0].content as string, /Earlier conversation summary:\n\nSUMMARY 1$/)
    assert.equal(engine[1].role, 'user')
    assert.ok(engine.length < snapshot.messages!.length)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('maybeAutoCompact: no second, redundant compaction right after a manual one — the >80% reading predates it (compactionAppliedAt)', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const ctxMax = 8192
    const conv = db.createConversation({ title: 'T', modelKey: 'm' })
    for (let i = 0; i < 23; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `m${i} ` + 'x'.repeat(1000))
    db.addMessage(conv.id, 'assistant', 'last ' + 'x'.repeat(1000), { stats: { ctxUsed: 7000, ctxMax } })
    await new Promise((r) => setTimeout(r, 5)) // the user clicks Compact after that reply, never in the same millisecond
    const prompts: string[] = []
    const fetchImpl = recordingFetch(prompts)
    await compactConversation(fakeDeps(db, ctxMax), conv.id, { upstream: localUpstream(ctxMax), fetchImpl }) // manual Compact
    const afterManual = db.getConversation(conv.id)!
    // The next send: snapshot, user row + placeholder, maybeAutoCompact.
    const snapshot = db.getConversation(conv.id, true)!
    db.addMessage(conv.id, 'user', 'short follow-up question')
    db.addMessage(conv.id, 'assistant', '', { stats: { aborted: false } })
    const events: string[] = []
    await maybeAutoCompact(fakeDeps(db, ctxMax), conv.id, snapshot, localUpstream(ctxMax), new AbortController().signal, async (p) => { events.push(p) }, { fetchImpl })
    assert.equal(prompts.length, 1, 'only the manual compaction may call the summarizer')
    assert.deepEqual(events, [])
    assert.equal(db.getConversation(conv.id)!.compactionUpToMessageId, afterManual.compactionUpToMessageId)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('setAsideFrozenCut: a cut frozen on a branch the user left is neither sent nor seeded into the next compaction; a DELETED cut still keeps its summary', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'T', modelKey: 'm' })
    const u1 = db.addMessage(conv.id, 'user', 'Write a web scraper in Python')
    db.addMessage(conv.id, 'assistant', 'Here is a Python scraper using requests + bs4 ...')
    db.addMessage(conv.id, 'user', 'Add retries')
    const cut = db.addMessage(conv.id, 'assistant', 'Added tenacity-based retries ...')
    db.addMessage(conv.id, 'user', 'Now add a CLI')
    db.addMessage(conv.id, 'assistant', 'argparse CLI ...')
    db.setConversationCompaction(conv.id, { summary: 'User wants a PYTHON scraper.', upToMessageId: cut.id, tokensBefore: 500 })
    // Edit-and-resend of the first message (the PUT route's own steps): the cut is frozen with the old branch.
    db.freezeTail(conv.id, u1.seq, u1.id)
    db.deactivateMessage(u1.id)
    db.addMessage(conv.id, 'user', 'Write a web scraper in Go', { variantGroup: db.getMessage(u1.id)!.variantGroup! })
    for (let i = 0; i < 6; i++) db.addMessage(conv.id, i % 2 === 0 ? 'assistant' : 'user', `go branch message ${i} with enough real content to count`)

    const stored = db.getConversation(conv.id, true)!
    const sent = buildEngineMessages(setAsideFrozenCut(db, stored), stored.messages!)
    assert.ok(!sent.some((m) => String(m.content).includes('PYTHON')), 'the abandoned branch\'s summary must not be sent')
    assert.equal(sent.length, stored.messages!.length) // uncompacted: every active message replayed

    const prompts: string[] = []
    await compactConversation(fakeDeps(db, 200), conv.id, { upstream: localUpstream(200), fetchImpl: recordingFetch(prompts) })
    assert.ok(!prompts[0].includes('PYTHON'), 'the abandoned branch\'s summary must not be folded into the new one')

    // Deleted (not deactivated): resolveCompactionCut's never-drop fallback still applies.
    db.setConversationCompaction(conv.id, { summary: 'Deleted-cut summary.', upToMessageId: 'deleted-msg-id', tokensBefore: 10 })
    const again = db.getConversation(conv.id, true)!
    assert.ok(buildEngineMessages(setAsideFrozenCut(db, again), again.messages!).some((m) => String(m.content).includes('Deleted-cut summary.')))
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('maybeAutoCompact: a compaction set aside for this branch (frozen cut) does not suppress auto-compaction of a >80% reading that predates it', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const ctxMax = 8192
    const conv = db.createConversation({ title: 'T', modelKey: 'm' })
    const u1 = db.addMessage(conv.id, 'user', 'Write a web scraper in Python')
    const cut = db.addMessage(conv.id, 'assistant', 'Here is a Python scraper ...')
    db.addMessage(conv.id, 'user', 'Add retries')
    // Edit-and-resend of the first message: the Python branch (and the cut on it) is frozen.
    db.freezeTail(conv.id, u1.seq, u1.id)
    db.deactivateMessage(u1.id)
    db.addMessage(conv.id, 'user', 'Write a web scraper in Go', { variantGroup: db.getMessage(u1.id)!.variantGroup! })
    for (let i = 0; i < 21; i++) db.addMessage(conv.id, i % 2 === 0 ? 'assistant' : 'user', `go m${i} ` + 'x'.repeat(1000))
    db.addMessage(conv.id, 'assistant', 'last ' + 'x'.repeat(1000), { stats: { ctxUsed: 7000, ctxMax } })
    await new Promise((r) => setTimeout(r, 5))
    // A compaction applied AFTER that reading, but on the Python branch (as after switching there,
    // compacting, and switching back): its cut is inactive on the Go branch, so it is set aside.
    db.setConversationCompaction(conv.id, { summary: 'User wants a PYTHON scraper.', upToMessageId: cut.id, tokensBefore: 500 })
    const snapshot = db.getConversation(conv.id, true)!
    assert.ok(snapshot.compactionAppliedAt! > snapshot.messages!.at(-1)!.createdAt)
    db.addMessage(conv.id, 'user', 'short follow-up question')
    db.addMessage(conv.id, 'assistant', '', { stats: { aborted: false } })
    const prompts: string[] = []
    const events: string[] = []
    await maybeAutoCompact(fakeDeps(db, ctxMax), conv.id, snapshot, localUpstream(ctxMax), new AbortController().signal, async (p) => { events.push(p) }, { fetchImpl: recordingFetch(prompts) })
    assert.equal(prompts.length, 1, 'the Go branch\'s >80% reading must be compacted')
    assert.deepEqual(events, ['start', 'end'])
    assert.ok(!prompts[0].includes('PYTHON'))
    const after = db.getConversation(conv.id)!.compactionUpToMessageId
    assert.ok(snapshot.messages!.some((m) => m.id === after), 'the new cut lands on the active (Go) branch')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

// One compaction per conversation: branch A's was replaced by branch B's, so A is replayed in full,
// while A's last reading was taken on A's compacted prompt. Gated on that reading alone, A was
// never compacted again and every turn sent its whole history, well past the context.
test('maybeAutoCompact: a branch whose own compaction another branch replaced is judged by its full history, not the reading taken under that compaction', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const ctxMax = 8192
    const conv = db.createConversation({ title: 'T', modelKey: 'm' })
    const u1 = db.addMessage(conv.id, 'user', 'Write a web scraper in Python')
    for (let i = 0; i < 29; i++) db.addMessage(conv.id, i % 2 === 0 ? 'assistant' : 'user', `python m${i} ` + 'x'.repeat(1000))
    const cutA = db.getMessages(conv.id).at(-6)!
    db.setConversationCompaction(conv.id, { summary: 'User wants a PYTHON scraper.', upToMessageId: cutA.id, tokensBefore: 6000 })
    await new Promise((r) => setTimeout(r, 5))
    db.addMessage(conv.id, 'user', 'Add a CLI')
    db.addMessage(conv.id, 'assistant', 'argparse CLI ...', { stats: { ctxUsed: 2500, ctxMax } }) // measured on A's compacted prompt
    // Edit the first question (branch B), which compacts on its own, replacing A's compaction...
    db.freezeTail(conv.id, u1.seq, u1.id)
    db.deactivateMessage(u1.id)
    const u1b = db.addMessage(conv.id, 'user', 'Write a web scraper in Go', { variantGroup: db.getMessage(u1.id)!.variantGroup! })
    const cutB = db.addMessage(conv.id, 'assistant', 'Here is a Go scraper ...')
    await new Promise((r) => setTimeout(r, 5))
    db.setConversationCompaction(conv.id, { summary: 'User wants a GO scraper.', upToMessageId: cutB.id, tokensBefore: 500 })
    // ...then switch back to A (the /activate route's steps).
    db.freezeTail(conv.id, u1b.seq, u1b.id)
    db.restoreTail(u1.id)
    db.setActiveVariant(db.getMessage(u1.id)!.variantGroup!, u1.id)

    const snapshot = db.getConversation(conv.id, true)!
    assert.equal(snapshot.messages!.length, 32)
    assert.equal(setAsideFrozenCut(db, snapshot).compactionSummary, undefined, 'A is replayed without any summary')
    const prompts: string[] = []
    const events: string[] = []
    await maybeAutoCompact(fakeDeps(db, ctxMax), conv.id, snapshot, localUpstream(ctxMax), new AbortController().signal, async (p) => { events.push(p) }, { fetchImpl: recordingFetch(prompts) })
    assert.equal(prompts.length, 1, 'A\'s full history (~9k estimated tokens of an 8192 context) must be compacted')
    assert.deepEqual(events, ['start', 'end'])
    assert.ok(!prompts[0].includes('GO scraper'), 'B\'s summary is not folded into A\'s')
    const after = db.getConversation(conv.id)!.compactionUpToMessageId
    assert.ok(snapshot.messages!.some((m) => m.id === after), 'the new cut lands on A')
    assert.ok(snapshot.compactionSummary, 'the turn builds on the fresh compaction')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

// ── voice clips ─────────────────────────────────────────────────────────────────────

const CLIP = 'data:audio/wav;base64,UklGRg=='
const CLIP_REF = `attachment:${'ab'.repeat(32)}.wav`

test('userTurnContent: a clip alone is a single input_audio part with no empty text part', () => {
  assert.deepEqual(userTurnContent('', undefined, [CLIP_REF]), [
    { type: 'input_audio', input_audio: { data: CLIP_REF, format: 'wav' } },
  ])
})

test('userTurnContent: text first, then each attachment in order as its own part type', () => {
  const image = 'data:image/png;base64,AAAA'
  assert.deepEqual(userTurnContent('what is said here', undefined, [image, CLIP]), [
    { type: 'text', text: 'what is said here' },
    { type: 'image_url', image_url: { url: image } },
    { type: 'input_audio', input_audio: { data: CLIP, format: 'wav' } },
  ])
})

test('userTurnContent: an mp3 reference names the mp3 format', () => {
  const ref = `attachment:${'cd'.repeat(32)}.mp3`
  assert.deepEqual(userTurnContent('', undefined, [ref]), [{ type: 'input_audio', input_audio: { data: ref, format: 'mp3' } }])
})

test('buildEngineMessages: an earlier voice-only turn is resent with its clip when the model hears audio', () => {
  const voice = makeMsg('user', '', { attachments: [CLIP_REF] })
  const reply = makeMsg('assistant', 'You asked about the weather.')
  const next = makeMsg('user', 'and tomorrow?')
  const out = buildEngineMessages(makeConv(), [voice, reply, next], next.id, { hearsAudio: true })
  assert.deepEqual(out[0].content, [{ type: 'input_audio', input_audio: { data: CLIP_REF, format: 'wav' } }])
  assert.equal(out[2].content, 'and tomorrow?')
})

test('buildEngineMessages: without hearsAudio an earlier voice-only turn is the placeholder, never an empty message', () => {
  const voice = makeMsg('user', '', { attachments: [CLIP_REF] })
  const reply = makeMsg('assistant', 'ok')
  const next = makeMsg('user', 'more')
  assert.equal(buildEngineMessages(makeConv(), [voice, reply, next], next.id, { hearsAudio: false })[0].content, VOICE_MESSAGE_PLACEHOLDER)
  assert.equal(buildEngineMessages(makeConv(), [voice, reply, next], next.id)[0].content, VOICE_MESSAGE_PLACEHOLDER)
})

test('buildEngineMessages: an earlier turn with typed text and a clip is just its text when the model does not hear', () => {
  const voice = makeMsg('user', 'my question', { attachments: [CLIP_REF] })
  const next = makeMsg('user', 'more')
  assert.equal(buildEngineMessages(makeConv(), [voice, makeMsg('assistant', 'a'), next], next.id, { hearsAudio: false })[0].content, 'my question')
})

test('buildEngineMessages: an earlier image-only turn is still not resent with its image, whatever the model hears', () => {
  const pic = makeMsg('user', 'look', { attachments: ['data:image/png;base64,AAAA'] })
  for (const hearsAudio of [true, false]) {
    assert.equal(buildEngineMessages(makeConv(), [pic, makeMsg('assistant', 'a'), makeMsg('user', 'q')], undefined, { hearsAudio })[0].content, 'look')
  }
})

test('buildEngineMessages: the answered turn carries its clip whether or not the model hears', () => {
  const voice = makeMsg('user', '', { attachments: [CLIP_REF] })
  for (const hearsAudio of [true, false, undefined]) {
    const out = buildEngineMessages(makeConv(), [voice], voice.id, { hearsAudio })
    assert.deepEqual(out[0].content, [{ type: 'input_audio', input_audio: { data: CLIP_REF, format: 'wav' } }])
  }
})

// ── history as text for an audio reply ─────────────────────────────────────────────────

const REPLY_CLIP_REF = `attachment:${'cd'.repeat(32)}.wav`

test('buildAudioReplyInstructions: the voice head, then the summary, then the earlier turns as a text transcript', () => {
  const m1 = makeMsg('user', 'old question')
  const m2 = makeMsg('assistant', 'old answer')
  const m3 = makeMsg('user', 'What is the capital of France?')
  const m4 = makeMsg('assistant', 'Paris.')
  const conv = makeConv({ systemPrompt: 'Be brief.', compactionSummary: 'They talked about geography.', compactionUpToMessageId: m2.id })
  const out = buildAudioReplyInstructions(conv, [m1, m2, m3, m4], 8192)
  assert.equal(out, [
    SPOKEN_REPLY_HEAD,
    'Earlier conversation summary:\n\nThey talked about geography.',
    'Earlier conversation (text transcript):\nUser: What is the capital of France?\nAssistant: Paris.',
  ].join('\n\n'))
})

test('buildAudioReplyInstructions: the conversation\'s long system prompt is replaced by the voice head, the transcript kept, within budget', () => {
  const longPrompt = `MARKER-SYSTEM-PROMPT Draw charts with fenced blocks. ${'What you know about the user from past conversations. '.repeat(70)}`
  const history = [makeMsg('user', 'What is the capital of France?'), makeMsg('assistant', 'Paris.')]
  const out = buildAudioReplyInstructions(makeConv({ systemPrompt: longPrompt }), history, 1000)
  assert.ok(out.startsWith(SPOKEN_REPLY_HEAD), out)
  assert.ok(!out.includes('MARKER-SYSTEM-PROMPT'))
  assert.ok(!out.includes('past conversations'))
  assert.ok(out.endsWith('Earlier conversation (text transcript):\nUser: What is the capital of France?\nAssistant: Paris.'), out)
  assert.ok(estimateTokens([{ role: 'system', content: out }]) <= 500 + 10, 'about half of the 1000-token context')
})

test('buildAudioReplyInstructions: with no earlier turns it is the voice head alone, whatever the system prompt', () => {
  assert.equal(buildAudioReplyInstructions(makeConv(), [], 8192), SPOKEN_REPLY_HEAD)
  assert.equal(buildAudioReplyInstructions(makeConv({ systemPrompt: 'Be brief.' }), [], 8192), SPOKEN_REPLY_HEAD)
})

test('buildAudioReplyInstructions: earlier voice messages are [Voice message], a wordless spoken reply is [Spoken reply], and no clip is ever sent', () => {
  const voice = makeMsg('user', '', { attachments: [CLIP_REF] })
  const spokenOnly = makeMsg('assistant', '', { attachments: [REPLY_CLIP_REF] })
  const typed = makeMsg('user', 'and now?')
  const words = makeMsg('assistant', 'Berlin.', { attachments: [REPLY_CLIP_REF] })
  const out = buildAudioReplyInstructions(makeConv(), [voice, spokenOnly, typed, words], 8192)
  assert.equal(out, `${SPOKEN_REPLY_HEAD}\n\nEarlier conversation (text transcript):\nUser: ${VOICE_MESSAGE_PLACEHOLDER}\nAssistant: ${SPOKEN_REPLY_PLACEHOLDER}\nUser: and now?\nAssistant: Berlin.`)
  assert.ok(!out.includes('attachment:'))
})

test('buildAudioReplyInstructions: a past reply\'s reasoning is left out even when the conversation preserves thinking', () => {
  const reply = makeMsg('assistant', 'Paris.', { reasoning: 'secret chain of thought' })
  const out = buildAudioReplyInstructions(makeConv({ preserveThinking: true }), [makeMsg('user', 'q'), reply], 8192)
  assert.ok(!out.includes('secret'))
  assert.ok(!out.includes('<think>'))
})

test('buildAudioReplyInstructions: the transcript fits about half the context, oldest turns dropped first, voice head kept', () => {
  const turns: Message[] = []
  for (let i = 0; i < 20; i++) turns.push(makeMsg(i % 2 ? 'assistant' : 'user', `turn ${i} ${'x'.repeat(200)}`))
  const conv = makeConv({ systemPrompt: 'Be brief.' })
  const out = buildAudioReplyInstructions(conv, turns, 1000)
  assert.ok(out.startsWith(SPOKEN_REPLY_HEAD))
  assert.ok(out.includes('turn 19 '), 'the newest turn is kept')
  assert.ok(!out.includes('turn 0 '), 'the oldest is dropped')
  const kept = out.split('\n').filter((l) => /^(User|Assistant): turn/.test(l)).map((l) => Number(l.match(/turn (\d+)/)![1]))
  assert.deepEqual(kept, Array.from({ length: kept.length }, (_, i) => 20 - kept.length + i), 'a contiguous run ending at the newest')
  assert.ok(estimateTokens([{ role: 'system', content: out }]) <= 500 + 10, 'about half of the 1000-token context')
  // A window too small for the head alone still sends it, with no turns.
  assert.equal(buildAudioReplyInstructions(conv, turns, 10), SPOKEN_REPLY_HEAD)
})

test('buildEngineMessages: an assistant message that is only a clip is [Spoken reply] for a text model, whether or not it hears audio', () => {
  const spokenOnly = makeMsg('assistant', '', { attachments: [REPLY_CLIP_REF] })
  const next = makeMsg('user', 'more')
  for (const hearsAudio of [true, false, undefined]) {
    const out = buildEngineMessages(makeConv(), [makeMsg('user', 'q'), spokenOnly, next], next.id, { hearsAudio })
    assert.equal(out[1].content, SPOKEN_REPLY_PLACEHOLDER)
  }
  const withWords = makeMsg('assistant', 'Paris.', { attachments: [REPLY_CLIP_REF] })
  assert.equal(buildEngineMessages(makeConv(), [makeMsg('user', 'q'), withWords, next], next.id, { hearsAudio: true })[1].content, 'Paris.')
})

// ── a voice message's transcript in history (ADR-485 D1) ──────────────────────────────

/** Earlier turns of every voice shape, the last user turn being the one answered. */
function voiceHistory(transcripts: { voiceOnly?: string; withNote?: string } = {}): Message[] {
  return [
    makeMsg('user', '', { attachments: [CLIP_REF], transcript: transcripts.voiceOnly }),
    makeMsg('assistant', '', { attachments: [REPLY_CLIP_REF] }),
    makeMsg('user', 'my question', { attachments: [CLIP_REF], transcript: transcripts.withNote }),
    makeMsg('assistant', 'Berlin.', { attachments: [REPLY_CLIP_REF] }),
    makeMsg('user', 'look', { attachments: ['data:image/png;base64,AAAA'] }),
    makeMsg('assistant', 'a cat'),
    makeMsg('user', 'and now?'),
  ]
}

/** The summarization prompt's transcript compactConversation sends for a chat that opens with the turns
 *  `addVoiceTurns` writes. */
async function summaryTranscript(addVoiceTurns: (db: ConversationStore, convId: string) => void): Promise<string> {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
    addVoiceTurns(db, conv.id)
    for (let i = 0; i < 6; i++) db.addMessage(conv.id, i % 2 === 0 ? 'assistant' : 'user', `message ${i} with enough real content to count as real tokens`)
    const prompts: string[] = []
    await compactConversation(fakeDeps(db, 200), conv.id, { fetchImpl: recordingFetch(prompts) })
    return (JSON.parse(prompts[0]) as { messages: { content: string }[] }).messages[1].content
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

function addVoiceOnlyAndNotedTurns(db: ConversationStore, convId: string): { voiceOnly: string; withNote: string } {
  const voiceOnly = db.addMessage(convId, 'user', '', { attachments: [CLIP_REF] }).id
  db.addMessage(convId, 'assistant', 'ok')
  const withNote = db.addMessage(convId, 'user', 'my question', { attachments: [CLIP_REF] }).id
  return { voiceOnly, withNote }
}

test('history with no transcript is byte-identical to before transcripts existed', async () => {
  const history = voiceHistory()
  const answered = history[history.length - 1].id
  const clip = `{"type":"input_audio","input_audio":{"data":"${CLIP_REF}","format":"wav"}}`
  const laterTurns = '{"role":"assistant","content":"Berlin."},{"role":"user","content":"look"},{"role":"assistant","content":"a cat"},{"role":"user","content":"and now?"}'
  const longTurns = [0, 1, 2, 3, 4].map((i) => `${i % 2 === 0 ? 'Assistant' : 'User'}: message ${i} with enough real content to count as real tokens`).join('\n\n')

  assert.equal(JSON.stringify(buildEngineMessages(makeConv(), history, answered, { hearsAudio: false })),
    `[{"role":"user","content":"[Voice message]"},{"role":"assistant","content":"[Spoken reply]"},{"role":"user","content":"my question"},${laterTurns}]`)
  assert.equal(JSON.stringify(buildEngineMessages(makeConv(), history, answered, { hearsAudio: true })),
    `[{"role":"user","content":[${clip}]},{"role":"assistant","content":"[Spoken reply]"},{"role":"user","content":[{"type":"text","text":"my question"},${clip}]},${laterTurns}]`)
  assert.equal(buildAudioReplyInstructions(makeConv(), history.slice(0, -1), 8192),
    `${SPOKEN_REPLY_HEAD}\n\n` + 'Earlier conversation (text transcript):\nUser: [Voice message]\nAssistant: [Spoken reply]\nUser: my question\nAssistant: Berlin.\nUser: look\nAssistant: a cat')
  assert.equal(await summaryTranscript((db, convId) => { addVoiceOnlyAndNotedTurns(db, convId) }),
    `User: [Voice message]\n\nAssistant: ok\n\nUser: my question\n\n${longTurns}`)
})

test('voiceTurnWords: the typed note and the transcript, either alone, or the placeholder for neither', () => {
  assert.equal(voiceTurnWords({ content: '', transcript: 'what is the weather' }), 'what is the weather')
  assert.equal(voiceTurnWords({ content: 'my question', transcript: 'what is the weather' }), 'my question\n\nwhat is the weather')
  assert.equal(voiceTurnWords({ content: 'my question' }), 'my question')
  assert.equal(voiceTurnWords({ content: '' }), VOICE_MESSAGE_PLACEHOLDER)
})

test('buildEngineMessages: an engine that does not hear gets an earlier voice turn\'s transcript, after its typed note', () => {
  const history = voiceHistory({ voiceOnly: 'what is the weather', withNote: 'in Berlin' })
  const out = buildEngineMessages(makeConv(), history, history[history.length - 1].id, { hearsAudio: false })
  assert.equal(out[0].content, 'what is the weather')
  assert.equal(out[2].content, 'my question\n\nin Berlin')
})

test('buildEngineMessages: an engine that hears still gets the clip, and not the transcript as well', () => {
  const history = voiceHistory({ voiceOnly: 'what is the weather', withNote: 'in Berlin' })
  const out = buildEngineMessages(makeConv(), history, history[history.length - 1].id, { hearsAudio: true })
  assert.deepEqual(out[0].content, [{ type: 'input_audio', input_audio: { data: CLIP_REF, format: 'wav' } }])
  assert.deepEqual(out[2].content, [{ type: 'text', text: 'my question' }, { type: 'input_audio', input_audio: { data: CLIP_REF, format: 'wav' } }])
})

test('buildAudioReplyInstructions: an earlier voice turn is its transcript, not [Voice message]', () => {
  const history = voiceHistory({ voiceOnly: 'what is the weather' })
  const out = buildAudioReplyInstructions(makeConv(), history.slice(0, -1), 8192)
  assert.ok(out.startsWith(`${SPOKEN_REPLY_HEAD}\n\nEarlier conversation (text transcript):\nUser: what is the weather\n`), out)
})

test('compactConversation: the summary prompt writes a voice turn as its transcript', async () => {
  const said = await summaryTranscript((db, convId) => {
    const ids = addVoiceOnlyAndNotedTurns(db, convId)
    db.setMessageTranscript(ids.voiceOnly, 'what is the weather')
    db.setMessageTranscript(ids.withNote, 'in Berlin')
  })
  assert.ok(said.startsWith('User: what is the weather\n\nAssistant: ok\n\nUser: my question\n\nin Berlin\n\n'), said)
})

// ── a stopped reply still unwinding is summarised only as far as it was heard (QG-2, ADR-500) ─────────────

const HEARD = 'The heard sentence.'
const UNHEARD = 'The UNHEARD sentence.'

/** A chat long enough to compact at a 200-token window, whose first reply (still unwinding after a Stop) has a heard
 *  length noted that covers only its first sentence. */
function chatWithAStoppedReply(db: ConversationStore): { convId: string; pendingHeard: (id: string) => number | undefined } {
  const conv = db.createConversation({ title: 'Test', modelKey: 'local-model' })
  db.addMessage(conv.id, 'user', 'message 0 with enough real content to count as real tokens')
  const stopped = db.addMessage(conv.id, 'assistant', `${HEARD} ${UNHEARD}`)
  for (let i = 2; i < 8; i++) db.addMessage(conv.id, i % 2 === 0 ? 'user' : 'assistant', `message ${i} with enough real content to count as real tokens`)
  return { convId: conv.id, pendingHeard: (id) => (id === stopped.id ? HEARD.length + 1 : undefined) }
}

test('compactConversation: a pending heard length cuts the reply it names before it is summarised', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const { convId, pendingHeard } = chatWithAStoppedReply(db)
    const prompts: string[] = []
    await compactConversation(fakeDeps(db, 200), convId, { fetchImpl: recordingFetch(prompts), pendingHeardChars: pendingHeard })
    assert.equal(prompts.length, 1)
    assert.ok(prompts[0].includes(HEARD), prompts[0].slice(0, 400))
    assert.ok(!prompts[0].includes(UNHEARD), 'the unheard text is never summarised')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('compactConversation: without pending heard lengths the reply is summarised whole', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const { convId } = chatWithAStoppedReply(db)
    const prompts: string[] = []
    await compactConversation(fakeDeps(db, 200), convId, { fetchImpl: recordingFetch(prompts) })
    assert.ok(prompts[0].includes(UNHEARD))
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('maybeAutoCompact: hands the pending heard lengths on to the compaction', async () => {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const { convId, pendingHeard } = chatWithAStoppedReply(db)
    db.addMessage(convId, 'assistant', 'last', { stats: { ctxUsed: 190, ctxMax: 200 } })
    const prompts: string[] = []
    const snapshot = db.getConversation(convId, true)!
    await maybeAutoCompact(fakeDeps(db, 200), convId, snapshot, localUpstream(200), new AbortController().signal, async () => {}, { fetchImpl: recordingFetch(prompts), pendingHeardChars: pendingHeard })
    assert.equal(prompts.length, 1)
    assert.ok(!prompts[0].includes(UNHEARD), 'the unheard text is never summarised')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

// ── the interrupted marker: only in what the model reads (arch 3.5, ADR-464) ─────────────

const interrupted = { stats: { aborted: true, interrupted: true, heardChars: 15 } }

test('the markers are worded as the architecture gives them', () => {
  assert.equal(INTERRUPTED_MARK, '[interrupted by the user; they heard only this much]')
  assert.equal(INTERRUPTED_UNANSWERED, '[interrupted by the user before any of this reply was heard; the question above is still unanswered]')
})

test('buildEngineMessages: an interrupted reply goes out with the marker after the text that was heard', () => {
  const out = buildEngineMessages(makeConv(), [makeMsg('user', 'Tell me three things.'), makeMsg('assistant', 'First sentence.', interrupted)])
  assert.equal(out[1].content, `First sentence.\n\n${INTERRUPTED_MARK}`)
})

test('buildEngineMessages: an interrupted reply nothing of which was heard says the question is still unanswered, and alternation holds', () => {
  const out = buildEngineMessages(makeConv(), [
    makeMsg('user', 'Tell me three things.'),
    makeMsg('assistant', '', interrupted),
    makeMsg('user', 'Just the first one, then.'),
  ])
  assert.deepEqual(out.map((m) => m.role), ['user', 'assistant', 'user'])
  assert.equal(out[1].content, INTERRUPTED_UNANSWERED)
})

test('buildEngineMessages: a reply that was not interrupted goes out unmarked', () => {
  const out = buildEngineMessages(makeConv(), [makeMsg('user', 'Hi.'), makeMsg('assistant', 'Hello.', { stats: { aborted: true } })])
  assert.equal(out[1].content, 'Hello.')
})

test('buildEngineMessages: the marker survives the preserved-thinking branch (E-40)', () => {
  const conv = makeConv({ preserveThinking: true })
  const reply = makeMsg('assistant', 'First sentence.', { ...interrupted, reasoning: 'Three things: a, b, c.' })
  const asField = buildEngineMessages(conv, [makeMsg('user', 'Tell me three things.'), reply], undefined, { reasoningField: true })
  assert.equal(asField[1].content, `First sentence.\n\n${INTERRUPTED_MARK}`)
  const inline = buildEngineMessages(conv, [makeMsg('user', 'Tell me three things.'), reply])
  assert.ok(String(inline[1].content).endsWith(`First sentence.\n\n${INTERRUPTED_MARK}`), String(inline[1].content))
})

test('buildEngineMessages: the marker is never written into the message itself', () => {
  const reply = makeMsg('assistant', 'First sentence.', interrupted)
  buildEngineMessages(makeConv(), [makeMsg('user', 'Tell me three things.'), reply])
  assert.equal(reply.content, 'First sentence.')
})

// ── P7-C7 (OR-13): a voice reply's context reading never judges the next turn ─────────────
// A voice turn's ctxUsed measures the slim voice prompt (ADR-501 d5), a fraction of the chat's real prompt: read as
// the chat's size it kept auto-compaction shut for the next typed turn.

test('lastCtxUsage: reads the last typed reply, not a newer voice reply', () => {
  const messages = [
    makeMsg('user', 'typed'),
    makeMsg('assistant', 'long typed answer', { stats: { ctxUsed: 29_000, ctxMax: 32_768 } }),
    makeMsg('user', 'spoken'),
    makeMsg('assistant', 'Short.', { stats: { ctxUsed: 1_400, ctxMax: 32_768, voice: true } }),
  ]
  assert.deepEqual(lastCtxUsage(messages), { ctxUsed: 29_000, ctxMax: 32_768 })
})

const VOICE_CTX_MAX = 8192
type ReplyStats = { ctxUsed: number; voice?: boolean }

/** A conversation of 20 long turns (about 6,900 tokens by estimate: over 80% of 8192) whose replies carry `replies`'
 *  stats in order, last reply last; then the next turn's snapshot, auto-compacted. Returns how many summaries ran. */
async function autoCompactionsAfter(replies: ReplyStats[]): Promise<number> {
  const root = makeTmpRoot()
  const db = new ConversationStore(root)
  try {
    const conv = db.createConversation({ title: 'T', systemPrompt: 'sys' })
    const turns = 20
    const firstMeasured = turns - replies.length
    for (let i = 0; i < turns; i++) {
      db.addMessage(conv.id, 'user', `q${i} ` + 'x'.repeat(600))
      const reply = i >= firstMeasured ? replies[i - firstMeasured] : undefined
      db.addMessage(conv.id, 'assistant', `a${i} ` + 'y'.repeat(600), reply ? { stats: { ...reply, ctxMax: VOICE_CTX_MAX } } : {})
    }
    const snapshot = db.getConversation(conv.id, true)!
    const prompts: string[] = []
    await maybeAutoCompact(fakeDeps(db, VOICE_CTX_MAX), conv.id, snapshot, localUpstream(VOICE_CTX_MAX), new AbortController().signal, async () => {}, { fetchImpl: recordingFetch(prompts) })
    return prompts.length
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

test('maybeAutoCompact: a typed reading over the threshold still compacts after a smaller voice reply', async () => {
  assert.equal(await autoCompactionsAfter([{ ctxUsed: 7_000 }, { ctxUsed: 1_400, voice: true }]), 1)
})

test('maybeAutoCompact: a voice reply newer than a small typed reading is floored by the full prompt estimate', async () => {
  assert.equal(await autoCompactionsAfter([{ ctxUsed: 1_000 }, { ctxUsed: 1_400, voice: true }]), 1)
})

test('maybeAutoCompact: a chat with only voice replies is judged by the full prompt estimate', async () => {
  assert.equal(await autoCompactionsAfter([{ ctxUsed: 1_200, voice: true }, { ctxUsed: 1_400, voice: true }]), 1)
})

test('maybeAutoCompact: a chat without voice replies is judged by its last reading alone, as before', async () => {
  assert.equal(await autoCompactionsAfter([{ ctxUsed: 1_000 }, { ctxUsed: 1_400 }]), 0)
})

test('maybeAutoCompact: a typed reading newer than every voice reply is judged alone, as before', async () => {
  assert.equal(await autoCompactionsAfter([{ ctxUsed: 1_400, voice: true }, { ctxUsed: 1_000 }]), 0)
})
