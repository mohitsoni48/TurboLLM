// Chat compaction (ADR-420) — ports Code's cut-point + summary shape (/compact,
// ADR-132/ADR-412) to Chat. This module owns everything PURE: prompt assembly (including
// withCurrentDate, moved here from chat-routes.ts since it's the same responsibility),
// cut resolution, the 80% auto-trigger check, and tail sizing. The async half
// (compactConversation, the actual summarization call) lives at the bottom and is the
// only part that touches the network or the DB write path.
//
// The single rule everything else here serves: resolveCompactionCut is re-run against the
// CURRENT active message list on every prompt build, never cached, and a deleted cut
// NEVER silently drops the summary — see resolveCompactionCut's own doc comment. This is a
// direct port of the fix in code-session.ts's resolveEffectiveHistory, not a re-derivation
// of it; when in doubt, that function is the reference implementation. (A cut that was
// deactivated rather than deleted is set aside first, by setAsideFrozenCut.)
//
// Task 3 appends compactConversation/maybeAutoCompact below and extends this import list
// with callChatUpstream/resolveChatUpstream/ChatUpstream/Deps at that point — NOT
// here, even though they're logically "for this file": this project's tsconfig has
// noUnusedLocals: true, so importing them before anything in the file uses them would fail
// Task 2's OWN typecheck step. Keep this file's imports exactly matched to what's actually
// referenced at the end of whichever task last touched it.
import { audioAttachmentFormat, isAudioAttachment } from './attachments.js'
import type { Conversation, ConversationStore, Message } from './db.js'
import { estimateTokens } from '../ext/context-limit.js'
import { flattenInstructions, SPOKEN_REPLY_PLACEHOLDER, VOICE_MESSAGE_PLACEHOLDER } from '../engines/audio-reply/instructions.js'
import { callChatUpstream, resolveChatUpstream, type ChatUpstream } from './chat-upstream.js'
import type { Deps } from '../deps.js'
import { applyPendingHeard, type PendingHeardChars } from './heard-text-cut.js'

// ── current-date injection (moved from chat-routes.ts, unchanged behavior) ─────────────
// The date used to be baked into conv.systemPrompt once, client-side, at conversation
// creation — so a chat started in March still told the model it was March in July.
// It is now assembled per request instead, on every path that builds engineMessages.

/** Matches the app's own injected date line so a prompt persisted with a stale copy can be
 *  cleaned before the fresh one is appended (the model must never see two dates). Deliberately
 *  narrow — whole line, our exact opening, length-bounded — so user-authored prose that merely
 *  mentions a date survives. Also matches the line this file emits, keeping the strip idempotent. */
// `$` (with /m) is load-bearing: it forces the length bound to cover the WHOLE line, so a long
// user-authored line that merely opens this way fails to match instead of being truncated at 140.
export const BAKED_DATE_LINE = /^Today['’]s date is [^\n]{0,140}$\n?/gm

/** DATE ONLY, never a clock time: llama.cpp prefix-caching keys on the prompt prefix, so a
 *  per-turn timestamp would invalidate the prefill cache on every single turn. */
function currentDateLine(now: Date): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `Today's date is ${y}-${m}-${d}. Use it only when the request depends on the current date; otherwise ignore it.`
}

/** Stored system prompt + today's date, appended LAST so everything ahead of it stays a stable
 *  cache prefix across a date rollover. Callers must keep gating on a non-empty stored prompt —
 *  the Blank agent means zero system message, and that still holds. */
export function withCurrentDate(systemPrompt: string, now = new Date()): string {
  const base = systemPrompt.replace(BAKED_DATE_LINE, '').replace(/\n{3,}/g, '\n\n').trim()
  return base ? `${base}\n\n${currentDateLine(now)}` : currentDateLine(now)
}

// ── auto-trigger threshold ──────────────────────────────────────────────────────────────

/** Fixed at 80% — matches Code's own /compact threshold (ADR-132), which explicitly
 *  rejected making this configurable. Chat matches Code's number rather than inventing a
 *  second one. */
export const AUTO_COMPACT_THRESHOLD = 0.8

export function shouldAutoCompact(ctxUsed: number, ctxMax: number): boolean {
  if (ctxMax <= 0) return false
  return ctxUsed / ctxMax > AUTO_COMPACT_THRESHOLD
}

/** The context usage the NEXT turn should be judged against: whatever the last typed assistant
 *  reply that actually completed a generation reported. A voice reply's reading is never it: it measures the slim
 *  voice prompt (ADR-501 d5), not the chat's (OR-13). Mirrors ChatScreen.tsx's own
 *  `messages.findLast((m) => m.role === 'assistant')?.stats` read for the context meter —
 *  same source of truth on both sides. A fresh placeholder row (empty stats, mid-generation)
 *  is skipped rather than zeroing the result out. */
export function lastCtxUsage(messages: Message[]): { ctxUsed: number; ctxMax: number } {
  const last = lastMeasuredReply(messages)
  return { ctxUsed: last?.stats?.ctxUsed ?? 0, ctxMax: last?.stats?.ctxMax ?? 0 }
}

/** The message lastCtxUsage reads its numbers from. A ctxUsed of 0 is skipped like a missing one:
 *  no prompt is 0 tokens, so it is a turn the engine measured nothing of (a send refused on its
 *  first round, written as 0 before chat-routes.ts left it out; one that failed or was stopped
 *  before any usage or prompt progress arrived). Read as a measurement it said "empty", and the
 *  auto-compaction gate stayed shut for a chat the engine had just refused for its size. */
function lastMeasuredReply(messages: Message[]): Message | undefined {
  return [...messages].reverse().find((m) => m.role === 'assistant' && !!m.stats?.ctxUsed && m.stats.voice !== true)
}

/** The newest voice reply when it came after `reading` (or there is no reading): the chat may have grown since that
 *  reading by more than any measurement says, so the next turn is judged by the full prompt's estimate too (OR-13). */
function voiceReplyAfter(messages: Message[], reading: Message | undefined): Message | undefined {
  const newestVoice = messages.findLastIndex((m) => m.role === 'assistant' && m.stats?.voice === true)
  if (newestVoice < 0 || (reading && messages.indexOf(reading) > newestVoice)) return undefined
  return messages[newestVoice]
}

// ── cut resolution ───────────────────────────────────────────────────────────────────

/** Resolves a conversation's persisted compaction cut against its CURRENT active message
 *  list. Same unresolvable-cut rule as code-session.ts's resolveEffectiveHistory: an
 *  unresolvable cut (the message was deleted outright) still surfaces its summary —
 *  replaying every active message alongside a redundant summary loses nothing, whereas
 *  dropping the summary would lose a real (if now unanchored) one. A cut that was
 *  DEACTIVATED (edit-freeze, branch switch) never reaches this function — callers pass it
 *  through setAsideFrozenCut first. Never returns a PARTIAL cut. No edit/branch/delete route
 *  needs to know this function exists — it is re-run fresh on every prompt build, purely as a
 *  function of (compactionUpToMessageId, activeMessages), so nothing is ever cleared out from
 *  under it except an explicit undo (clearConversationCompaction) or a new compaction
 *  overwriting it. */
export function resolveCompactionCut(
  conv: Pick<Conversation, 'compactionSummary' | 'compactionUpToMessageId'>,
  activeMessages: Message[],
): { summary: string | null; rest: Message[] } {
  if (!conv.compactionUpToMessageId || !conv.compactionSummary) return { summary: null, rest: activeMessages }
  const cutIdx = activeMessages.findIndex((m) => m.id === conv.compactionUpToMessageId)
  // A cut resolved to the LAST active message (never produced by pickCompactionCut itself, but
  // reachable if messages after the cut get deleted) would otherwise leave `rest` empty — an
  // engine prompt with a summary and no active turn at all. Same never-lossy treatment as an
  // unresolvable cut: fall back to the full active list rather than send a degenerate prompt.
  // A cut ON a user turn whose reply follows it (only compactions picked before
  // pickCompactionCut aligned its tail to a user turn) would open the tail on that reply, right
  // after the system message — which alternation-enforcing templates reject on every turn. Keep
  // the cut's user turn in the tail instead: it is also in the summary, so nothing is lost.
  // (The one place this deliberately differs from resolveEffectiveHistory.)
  const keepCutTurn = cutIdx !== -1 && activeMessages[cutIdx].role === 'user' && activeMessages[cutIdx + 1]?.role === 'assistant'
  const rest = cutIdx === -1 || cutIdx === activeMessages.length - 1 ? activeMessages : activeMessages.slice(keepCutTurn ? cutIdx : cutIdx + 1)
  return { summary: conv.compactionSummary, rest }
}

/** A cut message that still exists but is inactive was frozen by a user-message edit or a
 *  branch switch: its summary describes the branch the user LEFT, which can contradict the
 *  active one (and would be folded into it for good by the next compaction's priorSummary).
 *  Unlike a deleted cut, its summary is not redundant, so this build treats the conversation
 *  as uncompacted — every active message is replayed. Only this call's copy is cleared; the
 *  stored fields are untouched, so switching back to that branch applies the summary again
 *  (unless a compaction on this branch has replaced it — compaction never deletes a message,
 *  so that branch is then replayed in full, which can exceed the context: maybeAutoCompact
 *  judges it by that full size, not by a reading taken under its replaced summary). */
export function setAsideFrozenCut(db: Pick<ConversationStore, 'getMessage'>, conv: Conversation): Conversation {
  if (!conv.compactionUpToMessageId || db.getMessage(conv.compactionUpToMessageId)?.isActive !== false) return conv
  return { ...conv, compactionSummary: undefined, compactionUpToMessageId: undefined, compactionTokensBefore: undefined }
}

// ── prompt assembly ──────────────────────────────────────────────────────────────────

/** The one place engine messages get built — replaces the two inline copies that used to
 *  live in chat-routes.ts's POST /messages and POST /continue handlers. `activeMessages`
 *  is the caller's responsibility to have already filtered to the turn's real history (e.g.
 *  excluding the just-inserted placeholder assistant row), exactly as those two call sites
 *  already did before this extraction. */
/** GitHub #52: when preserveThinking is on, fold past reasoning back into what's resent so
 *  the model sees its own prior thinking, not just the final answer — the default behavior
 *  (off) matches what's always been sent. Only ever applies to the raw tail; reasoning
 *  behind the cut is already folded into the summary text itself, not resent. Shared by
 *  buildEngineMessages (what actually gets sent) and the tail-sizing estimate below (how
 *  big that will be) so the two can never drift apart — reasoning can run 2-3x longer than
 *  the visible content, and a sizing estimate that only looked at `content` would badly
 *  under-count every conversation using this setting (confirmed live: a real preserveThinking
 *  conversation's tail estimated at 19.8k tokens sent as 65k once the fold is counted). */
function effectiveTailText(preserveThinking: boolean, m: Message): string {
  return (preserveThinking && m.role === 'assistant' && m.reasoning?.trim())
    ? `<think>\n${m.reasoning}\n</think>\n\n${m.content}`
    : m.content
}

/** A user turn as the engine receives it: the attached documents' text folded ahead of the
 *  typed text, then its attachments as multimodal parts, an image as `image_url` and a voice clip as
 *  `input_audio` (attachments.ts tells them apart). Shared by POST /messages (a new turn) and
 *  buildEngineMessages (the turn /continue answers again — Regenerate, edit-and-resend), so a
 *  re-answered turn carries exactly what its first send did. A clip's `data` is the attachment string
 *  here; AttachmentStore.resolveMedia makes it the base64 an engine reads. */
export function userTurnContent(text: string, docContext: string | undefined, attachments: string[]): unknown {
  const fullContent = docContext ? (text ? `${docContext}\n\n${text}` : docContext) : text
  return attachments.length
    ? [
        ...(fullContent ? [{ type: 'text', text: fullContent }] : []),
        ...attachments.map(mediaPart),
      ]
    : fullContent
}

function mediaPart(attachment: string): unknown {
  const format = audioAttachmentFormat(attachment)
  return format === null
    ? { type: 'image_url', image_url: { url: attachment } }
    : { type: 'input_audio', input_audio: { data: attachment, format } }
}

/** What stands in for a voice message in a prompt that cannot carry its audio. */
export { VOICE_MESSAGE_PLACEHOLDER }

/** An earlier user turn that was spoken, as it is resent. Images and documents of earlier turns are not resent (their
 *  turn's text and the reply to them carry the conversation on), but a voice message may have no text at all: resent
 *  as text alone, every spoken turn would reach the model empty and the conversation would be the assistant talking to
 *  itself. So an engine that hears gets the clips again, and one that does not gets a placeholder where there is no
 *  typed text, which keeps the turn from being an empty message (several chat templates refuse one). */
function spokenTurnContent(text: string, clips: string[], hearsAudio: boolean, transcript?: string): unknown {
  if (hearsAudio) return userTurnContent(text, undefined, clips)
  return voiceTurnWords({ content: text, transcript })
}

/** What a user's voice message said, for a prompt that cannot carry its audio: its typed note and its transcript,
 *  or the placeholder when it has neither (ADR-485 D1). */
export function voiceTurnWords(m: Pick<Message, 'content' | 'transcript'>): string {
  return [m.content.trim(), (m.transcript ?? '').trim()].filter(Boolean).join('\n\n') || VOICE_MESSAGE_PLACEHOLDER
}

/** What stands in for an assistant message that was spoken and has no words: a reply from an audio-to-audio model whose
 *  engine returned speech but no text. Its clip is never resent (only a user's is), and an empty assistant turn is the
 *  same trap an empty user turn is for a strict chat template. */
export { SPOKEN_REPLY_PLACEHOLDER }

/** A message as buildEngineMessages sends it: `reasoning_content` is a past turn's reasoning, for an engine whose
 *  templates read it there (see `reasoningField`). */
export type EngineMessage = { role: string; content: unknown; reasoning_content?: string }

/** What an image part becomes for an engine that reads no images (`withholdImages`, G-2). */
const IMAGE_OMITTED_PART = { type: 'text', text: '[image omitted: this engine cannot read images]' }

/** `answeringUserMessageId` — the user turn this generation answers, when it is already in
 *  `activeMessages` (/continue): it is rebuilt with its images and documents, as POST
 *  /messages sends a new turn. Every other turn is resent as text, as POST /messages does.
 *
 *  `reasoningField` (a LiteRT-LM engine): with preserveThinking on, a past turn's reasoning goes in the message's
 *  `reasoning_content`, the field LiteRT-LM's own conversation history keeps it in, and its template decides what the
 *  model sees, instead of `<think>` text in its content. The fold is Qwen's and DeepSeek's markup, which a template
 *  that knows it parses back out; a LiteRT-LM bundle's template mostly puts the content in verbatim (Qwen3-0.6B's,
 *  Gemma 3's, LFM2.5-VL's; Gemma 4's strips only its own thinking channel), so every past turn's reasoning, which the
 *  model's own history leaves out, filled its 4096-token context: on the Android app's server (and on `serve` for
 *  Qwen3-0.6B) a folded block of about 100 tokens of reasoning added about 100 prompt tokens on Qwen3-0.6B,
 *  gemma-3-270m-it and LFM2.5-VL-450M, and as reasoning_content none. LFM2.5's template reads reasoning_content and
 *  applies its own preserve_thinking (the chat's preserve_thinking kwarg, which the Android app's server passes to the
 *  template).
 *
 *  `withholdImages` (this machine's engine reads no images, G-2): the answered turn's images go as a text placeholder
 *  each, so a question asked with an image under another engine can still be answered. Older turns carry no images.
 *
 *  `hearsAudio` (the turn's upstream takes audio input): earlier voice messages are resent with their clips; see
 *  spokenTurnContent.
 *
 *  A reply the user interrupted (`stats.interrupted`) goes out with INTERRUPTED_MARK after its text, or as
 *  INTERRUPTED_UNANSWERED when none of it was heard; see withInterruptionNoted. */
export function buildEngineMessages(
  conv: Conversation, activeMessages: Message[], answeringUserMessageId?: string,
  opts: { reasoningField?: boolean; withholdImages?: boolean; hearsAudio?: boolean } = {},
): EngineMessage[] {
  const { summary, rest } = resolveCompactionCut(conv, activeMessages)
  const out: EngineMessage[] = []
  // ONE leading system message, with the summary folded in: chat templates that enforce strict
  // role alternation (Gemma 2/3, older Mistral) take only messages[0] as the system prompt and
  // raise on a second `system` turn — every post-compaction turn failed on them. The summary
  // goes after the date-stamped prompt, where it sat as its own message before.
  const system = [
    conv.systemPrompt ? withCurrentDate(conv.systemPrompt) : '',
    summary ? `Earlier conversation summary:\n\n${summary}` : '',
  ].filter(Boolean).join('\n\n')
  if (system) out.push({ role: 'system', content: system })
  for (const m of rest) {
    if (m.role === 'assistant' && !m.content.trim() && (m.attachments ?? []).some(isAudioAttachment)) {
      out.push({ role: m.role, content: SPOKEN_REPLY_PLACEHOLDER })
      continue
    }
    if (opts.reasoningField && conv.preserveThinking && m.role === 'assistant' && m.reasoning?.trim()) {
      out.push({ role: m.role, content: withInterruptionNoted(m, m.content), reasoning_content: m.reasoning })
      continue
    }
    if (m.id === answeringUserMessageId) {
      out.push({ role: m.role, content: answeredTurnContent(m, opts) })
      continue
    }
    const clips = m.role === 'user' ? (m.attachments ?? []).filter(isAudioAttachment) : []
    out.push({
      role: m.role,
      content: clips.length ? spokenTurnContent(m.content, clips, !!opts.hearsAudio, m.transcript) : withInterruptionNoted(m, effectiveTailText(!!conv.preserveThinking, m)),
    })
  }
  return out
}

/** What the model is told after a reply the user stopped or talked over (ADR-464, ADR-500): the reply was cut to what
 *  they heard. Only in what the model reads; never stored in a message or shown. */
export const INTERRUPTED_MARK = '[interrupted by the user; they heard only this much]'
/** The same, for a reply none of which was heard: the question before it still needs its answer. */
export const INTERRUPTED_UNANSWERED = '[interrupted by the user before any of this reply was heard; the question above is still unanswered]'

/** A reply's text as the model reads it, with the interruption noted when the user cut it short. An empty interrupted
 *  reply is the note alone, so the history still alternates. Empty means no visible content: an interrupted reply with
 *  reasoning but no text goes out as INTERRUPTED_UNANSWERED alone, since its question is still unanswered. */
function withInterruptionNoted(m: Message, text: string): string {
  if (!m.stats?.interrupted) return text
  return m.content.trim() ? `${text}\n\n${INTERRUPTED_MARK}` : INTERRUPTED_UNANSWERED
}

/** What a spoken reply is told in place of the conversation's system prompt. The first sentence is the interleaved
 *  text-and-audio instruction LFM audio models document. The conversation's own prompt (about 4,000 characters in the
 *  app: chart-drawing rules, the date, the user's name, a memory block) made the 2B model drift, measured live: it
 *  answered from the memory block or refused, and charts and formatting cannot be spoken anyway. With no prompt at all
 *  it described the clip instead of answering it, and added brevity instructions made it echo the question, so this is
 *  exactly these words and nothing more. */
export const SPOKEN_REPLY_HEAD = 'Respond with interleaved text and audio. You are TurboLLM, a helpful assistant. Answer the user.'

/** Where the earlier conversation goes for an audio reply. The realtime engines take only user items, and never an
 *  assistant's, so the context is one block of text: SPOKEN_REPLY_HEAD (never the conversation's system prompt), the
 *  compaction summary if there is one, and the earlier turns as a transcript. Earlier turns are never sent as audio, so the
 *  context cannot grow with every clip. Built from buildEngineMessages with `hearsAudio` off, so an earlier voice
 *  message is `[Voice message]` and an earlier spoken reply with no words is `[Spoken reply]`, and an earlier reply's
 *  reasoning is left out whatever the conversation's preserve-thinking setting.
 *
 *  `activeMessages` are the turns BEFORE the one being answered: that one is the request's input. The transcript is
 *  bounded to about half of `ctxMax` (counted as compaction counts), dropping the oldest turns first, so a long chat
 *  leaves the model room for the new clip and its answer; the head and summary are always kept. */
export function buildAudioReplyInstructions(conv: Conversation, activeMessages: Message[], ctxMax: number): string {
  const messages = buildEngineMessages({ ...conv, systemPrompt: '', preserveThinking: false }, activeMessages, undefined, { hearsAudio: false })
  const summary = messages[0]?.role === 'system' ? String(messages[0].content) : ''
  const head = [SPOKEN_REPLY_HEAD, summary].filter(Boolean).join('\n\n')
  const turns = messages
    .filter((m): m is EngineMessage & { role: 'user' | 'assistant'; content: string } => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, text: m.content }))
  return flattenInstructions(head, turns, ctxMax)
}

function answeredTurnContent(m: Message, { withholdImages }: { withholdImages?: boolean }): unknown {
  const content = userTurnContent(m.content, m.docContext, m.attachments)
  return withholdImages && Array.isArray(content) ? content.map(omitImagePart) : content
}

function omitImagePart(part: { type: string }): unknown {
  return part.type === 'image_url' ? IMAGE_OMITTED_PART : part
}

// ── tail sizing ──────────────────────────────────────────────────────────────────────

/** How much of ctxMax the RAW tail (messages left uncompacted, sent verbatim) should try
 *  to occupy. Started at 0.4 (mirroring Code's own keepRecentTokens); cut to 0.15 on
 *  founder feedback 2026-09-12, for two reasons that are really the same one: reserving
 *  40% of the window for the tail means compaction frees far less than the user expected
 *  at the moment they reached for it, AND it strands the cut deep in the conversation —
 *  a 200k-context chat kept ~80k of raw tail, putting the transcript divider 13 messages
 *  from the end, where it reads as a line dropped at random mid-conversation rather than
 *  "everything above here is now a summary". 15% still leaves a substantial verbatim tail
 *  (~30k tokens on a 200k model), and pickCompactionCut's "always keep at least the last
 *  message" floor covers small-context models where 15% is only a turn or two. */
const KEEP_RECENT_FRACTION = 0.15

/** Below this many messages, compacting saves nothing worth a model call. */
const MIN_MESSAGES_TO_COMPACT = 4

/** `estimateTokens` (context-limit.ts) is deliberately calibrated to UNDER-estimate: its own
 *  comment says so, because it exists for `checkContextFits`, where a false "fits" wastes one
 *  generation but a false "doesn't fit" refuses a request that would have worked — the safe
 *  direction is to lowball. That bias is exactly backwards for deciding whether there's real
 *  work to compact: an underestimate here means "nothing to compact" for a conversation the
 *  engine itself reports is genuinely near its limit. Anchors the naive per-message weights
 *  to the engine's own last-reported prompt size for this pool, via one scale factor, so the
 *  RELATIVE sizing (which messages make the cut) still comes from estimateTokens while the
 *  ABSOLUTE budget comparison uses a real number. Clamped so one noisy or tiny-pool data
 *  point can't swing the cut to a degenerate place; `realCtxUsed` is optional (tests, and any
 *  future caller without a real number in hand) and simply no-ops back to the raw estimate.
 *  `preserveThinking` must match what buildEngineMessages will actually fold into the tail
 *  (see effectiveTailText) — confirmed live: a real preserveThinking conversation's tail
 *  looked like a 9.8x under-estimate (content-only) until the reasoning fold was counted,
 *  which alone brought it to 2.98x — comfortably inside this clamp, not requiring a wider one. */
function calibratedTokenScale(pool: Message[], realCtxUsed: number | undefined, preserveThinking: boolean, hearsAudio: boolean): number {
  if (!realCtxUsed) return 1
  const raw = estimateTokens(pool.map((m) => ({ role: m.role, content: effectiveTailText(preserveThinking, m) }))) + voiceClipTokens(pool, hearsAudio)
  if (raw < 200) return 1 // too little text for the ratio to mean anything
  return Math.min(4, Math.max(0.5, realCtxUsed / raw))
}

/** What one voice clip is taken to cost a model that hears it. The row names the clip's file, not its length, and
 *  audio models spend from about six to twenty-five tokens on a second of sound, so a spoken message of ten or twenty
 *  seconds is a few hundred. Rough, and enough: counted as nothing, every spoken turn fitted the kept tail for free. */
const VOICE_CLIP_TOKENS = 300

/** What the voice clips of `messages` add to a prompt for a model that hears, which is resent every earlier clip
 *  (spokenTurnContent). Nothing for one that does not: it gets the turn's text, or a placeholder. Only a user's clip
 *  counts: a clip on an assistant message (a spoken reply) is never resent, its text stands in. */
function voiceClipTokens(messages: Message[], hearsAudio: boolean): number {
  if (!hearsAudio) return 0
  let clips = 0
  for (const m of messages) if (m.role === 'user') clips += (m.attachments ?? []).filter(isAudioAttachment).length
  return clips * VOICE_CLIP_TOKENS
}

/** Chooses how much of `pool` (already past any earlier compaction cut — see
 *  resolveCompactionCut's `rest`) to fold into a NEW summary, leaving a raw tail sized to
 *  ~15% of ctxMax (KEEP_RECENT_FRACTION, above) so the very next reply isn't answered from
 *  a summary-only prompt. Always
 *  keeps at least the single most recent message in the tail, even if it alone exceeds
 *  budget — an oversized tail is better than an empty one — and the tail always opens on a
 *  user turn (see the alignment step below). Returns null when there is
 *  nothing worth compacting: too few messages, or the whole pool already fits the tail
 *  budget. `realCtxUsed` — the engine's own last-reported prompt size for this exact pool,
 *  from `lastCtxUsage` — calibrates the estimate; see calibratedTokenScale. `preserveThinking`
 *  must be the conversation's own flag, so the sizing estimate matches what actually gets
 *  resent (see effectiveTailText), and `hearsAudio` the upstream's, for the same reason (see
 *  voiceClipTokens). */
export function pickCompactionCut(pool: Message[], ctxMax: number, realCtxUsed?: number, preserveThinking = false, hearsAudio = false): { toSummarize: Message[]; cutMessageId: string; tokensBefore: number } | null {
  if (pool.length < MIN_MESSAGES_TO_COMPACT) return null
  const scale = calibratedTokenScale(pool, realCtxUsed, preserveThinking, hearsAudio)
  const keepBudget = Math.max(1, Math.round(ctxMax * KEEP_RECENT_FRACTION))
  let tailStart = pool.length
  let tailTokens = 0
  while (tailStart > 0) {
    const next = pool[tailStart - 1]
    const nextTokens = (estimateTokens([{ role: next.role, content: effectiveTailText(preserveThinking, next) }]) + voiceClipTokens([next], hearsAudio)) * scale
    if (tailStart < pool.length && tailTokens + nextTokens > keepBudget) break
    tailTokens += nextTokens
    tailStart--
  }
  if (tailStart <= 0) return null // the whole pool already fits the tail budget
  // The kept tail must open on a user turn: buildEngineMessages puts it right after the one
  // system message, and templates that enforce alternation (Gemma, older Mistral) reject an
  // assistant turn there. Move the cut forward to the next user turn (summarizing a little
  // more); if the tail holds none, widen it back to the nearest one instead.
  let userStart = tailStart
  while (userStart < pool.length && pool[userStart].role !== 'user') userStart++
  if (userStart === pool.length) {
    userStart = tailStart
    while (userStart > 0 && pool[userStart].role !== 'user') userStart--
  }
  tailStart = userStart
  if (tailStart <= 0) return null // the only user turn is the pool's first: nothing left to summarize
  const toSummarize = pool.slice(0, tailStart)
  const tokensBefore = Math.round((estimateTokens(toSummarize.map((m) => ({ role: m.role, content: effectiveTailText(preserveThinking, m) }))) + voiceClipTokens(toSummarize, hearsAudio)) * scale)
  return { toSummarize, cutMessageId: toSummarize[toSummarize.length - 1].id, tokensBefore }
}

// ── the summarization call ──────────────────────────────────────────────────────────

/** Bounded, background-priority — this is NOT an interactive Code turn, so it does not
 *  need Code's own 600s GATE_QUEUE_TIMEOUT_MS (code-session.ts). Short enough that a
 *  stuck compaction gives up well before it could look like a hung chat turn. Without it
 *  the acquire inherits gate.ts's 180s DEFAULT_ACQUIRE_TIMEOUT_MS, which — stacked on the
 *  summarization timeout below — put up to 240s of unstoppable wait in the turn's own
 *  critical path. */
const COMPACTION_GATE_TIMEOUT_MS = 60_000

/** How long the one summarization call may take before it is abandoned. Named rather than
 *  inlined because it is half of the worst-case in-turn stall above; the two numbers are
 *  read together or not at all. */
const SUMMARIZATION_TIMEOUT_MS = 60_000

/** What a turn route or a test may add to a compaction. */
export interface CompactionOptions {
  /** Test-only: production call sites never pass it, so the summarisation call uses the real global `fetch`. A real
   *  option rather than a magic property smuggled onto `d`, so a test double can never be mistaken for daemon state. */
  fetchImpl?: typeof fetch
  /** The heard lengths of stopped replies still unwinding, as the turn took them with its snapshot: those replies are
   *  summarised only as far as they were heard. */
  pendingHeardChars?: PendingHeardChars
}

const noPendingHeard: PendingHeardChars = () => undefined

function buildSummarizationPrompt(priorSummary: string | null, toSummarize: Message[]): { role: string; content: string }[] {
  // A user's voice turn is written as its words; one with none, and a spoken reply with no words, is named as one,
  // not left an empty line.
  const said = (m: Message): string => {
    const spoken = (m.attachments ?? []).some(isAudioAttachment)
    if (spoken && m.role === 'user') return voiceTurnWords(m)
    if (m.content) return m.content
    return spoken ? SPOKEN_REPLY_PLACEHOLDER : ''
  }
  const transcript = toSummarize.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${said(m)}`).join('\n\n')
  const priorBlock = priorSummary ? `Summary of the conversation so far:\n${priorSummary}\n\n---\n\n` : ''
  return [
    {
      role: 'system',
      content: 'Summarize the conversation below so it can replace the raw messages while preserving everything a later reply would need: decisions made, facts stated, ongoing tasks, and the user\'s stated preferences. Be concise but do not drop anything load-bearing. Reply with ONLY the summary — no preamble, no "Here is a summary". /no_think',
    },
    { role: 'user', content: `${priorBlock}${transcript}` },
  ]
}

/** Manual /compact-equivalent AND the async half auto-compact calls into. Summarizes
 *  everything in the pool past any EARLIER compaction cut (resolveCompactionCut's `rest`),
 *  seeding the old summary as context so a second compaction compounds instead of
 *  re-summarizing from scratch. Always runs through the chat's OWN upstream — the same
 *  local-or-linked-host resolution every other chat turn uses (chat-upstream.ts) — never a
 *  second model or a second server. Throws (never silently no-ops) on: conversation not
 *  found, upstream unavailable, nothing worth compacting, or a failed/empty summary — the
 *  caller (maybeAutoCompact for the auto path; the /compact route for the manual path)
 *  decides what "throws" means for its own contract.
 *
 *  `opts.upstream` is that chat's ALREADY-RESOLVED upstream, passed down by the caller —
 *  the same shape autoTitle takes (chat-routes.ts), and for the same reason: re-resolving
 *  here would have to call `resolveChatUpstream(d)` with no requested model, which always
 *  takes the LOCAL branch. For a Turbo Link chat that either throws `model_not_loaded`
 *  (compaction silently never runs, forever) or summarizes with whatever unrelated local
 *  model happens to be up while sizing the tail against ITS context window rather than the
 *  remote one the 80% trigger was measured against. The fallback below exists only for a
 *  caller that genuinely has no upstream in hand.
 *
 *  `opts.signal` is the turn's own AbortController signal, so Stop can actually reach both
 *  halves of the wait (gate queue + summarization call) instead of leaving an uninterruptible
 *  blocking call in the chat turn's critical path.
 *
 *  `opts.activeMessages` is a turn route's snapshot of the history from BEFORE it inserted the
 *  turn's own user row and placeholder (maybeAutoCompact passes it). Re-reading would put both
 *  in the pool, and pickCompactionCut's "keep the last message" floor would then protect only
 *  the empty placeholder — the message the user just sent could be summarized before it was
 *  ever answered, and the cut would land outside the snapshot the turn then builds from. */
export async function compactConversation(
  d: Deps,
  convId: string,
  opts?: CompactionOptions & { upstream?: ChatUpstream; signal?: AbortSignal; activeMessages?: Message[] },
): Promise<{ summary: string; upToMessageId: string; tokensBefore: number }> {
  const stored = d.db.getConversation(convId, !opts?.activeMessages)
  if (!stored) throw new Error('not_found')
  const conv = setAsideFrozenCut(d.db, stored)
  // A stopped reply still unwinding is summarised only as far as it was heard (ADR-500): Stop frees the chat at once,
  // so this can run before that reply's own save writes its cut.
  const activeMessages = applyPendingHeard(opts?.activeMessages ?? conv.messages ?? [], opts?.pendingHeardChars ?? noPendingHeard)

  const { summary: priorSummary, rest: pool } = resolveCompactionCut(conv, activeMessages)

  let upstream: ChatUpstream
  if (opts?.upstream) {
    upstream = opts.upstream
  } else {
    const resolved = resolveChatUpstream(d)
    if (!resolved.ok) throw new Error(resolved.code)
    upstream = resolved.upstream
  }

  // The engine's own last-reported prompt size for this pool (already computed for the 80%
  // auto-trigger check) calibrates pickCompactionCut's char-based estimate against reality —
  // see calibratedTokenScale's doc comment for why the raw estimate alone under-fires.
  const { ctxUsed: realCtxUsed } = lastCtxUsage(activeMessages)
  const picked = pickCompactionCut(pool, upstream.ctxMax, realCtxUsed, !!conv.preserveThinking, !!upstream.hearsAudio)
  if (!picked) throw new Error('nothing_to_compact')

  const promptMessages = buildSummarizationPrompt(priorSummary, picked.toSummarize)
  const tokensBefore = picked.tokensBefore

  // Same low-priority-background gate acquisition autoTitle uses (chat-routes.ts) — a
  // compaction call must never contend with real foreground chat/agent work for the
  // local engine's slot queue. Remote turns cost this machine nothing but a socket.
  // Unlike autoTitle (fire-and-forget behind a setTimeout, so its queue wait is invisible),
  // this is AWAITED inside the turn — hence signal + an explicit timeout, exactly what every
  // other in-turn acquire in this codebase passes (code-session.ts).
  const release = d.gate && !upstream.remote
    ? await d.gate.acquire('bg', { signal: opts?.signal, timeoutMs: COMPACTION_GATE_TIMEOUT_MS })
    : null
  // The caller's Stop and the hard cap, together: whichever fires first ends the call.
  const timeoutSignal = AbortSignal.timeout(SUMMARIZATION_TIMEOUT_MS)
  const callSignal = opts?.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal
  let res: Response
  try {
    res = await callChatUpstream(upstream, {
      model: upstream.modelField,
      messages: promptMessages,
      stream: false,
      temperature: 0.3,
      max_tokens: 1024,
      thinking_budget_tokens: 0,
      chat_template_kwargs: { enable_thinking: false },
    }, callSignal, opts?.fetchImpl, d)
  } finally {
    release?.()
  }
  if (!res.ok) throw new Error(`summarization_failed_${res.status}`)
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
  const summary = (data.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  if (!summary) throw new Error('empty_summary')

  d.db.setConversationCompaction(convId, { summary, upToMessageId: picked.cutMessageId, tokensBefore })
  return { summary, upToMessageId: picked.cutMessageId, tokensBefore }
}

/** Called from both turn-starting routes (chat-routes.ts) right after the turn's 'meta'
 *  frame (its run's frame 0), BEFORE the new turn's messages are built — so a successful compaction is
 *  reflected in the very same turn's prompt. `conv` is mutated in place with the fresh
 *  compaction fields on success so the caller's own buildEngineMessages call (right after
 *  this returns) sees them without a second DB read. Best-effort, same contract as
 *  autoTitle: a failed compaction must never surface to the user or block the turn — it
 *  just proceeds against the full (uncompacted) history, exactly today's behavior.
 *
 *  `upstream` and `signal` are REQUIRED, not optional: both call sites are turn routes that
 *  already hold the turn's resolved upstream and its AbortController, and a compaction that
 *  guessed either one would be exactly the two defects they exist to prevent (a remote chat
 *  summarized by an unrelated local model, and a Stop that cannot reach an awaited call).
 *  Passed straight through — this function re-resolves nothing. `opts` goes to
 *  compactConversation as it is (CompactionOptions). */
export async function maybeAutoCompact(
  d: Deps,
  convId: string,
  conv: Conversation,
  upstream: ChatUpstream,
  signal: AbortSignal,
  emitCompactionEvent: (phase: 'start' | 'end') => Promise<void>,
  opts: CompactionOptions = {},
): Promise<void> {
  const messages = conv.messages ?? []
  const measured = lastMeasuredReply(messages)
  const compactedSinceReading = !!conv.compactionAppliedAt && !!measured && conv.compactionAppliedAt > measured.createdAt
  const shown = setAsideFrozenCut(d.db, conv)
  let { ctxUsed, ctxMax } = lastCtxUsage(messages)
  const newerVoiceReply = voiceReplyAfter(messages, measured)
  if (newerVoiceReply) {
    ctxUsed = Math.max(ctxUsed, estimateTokens(buildEngineMessages(shown, messages) as Array<{ role: string; content: string }>))
    ctxMax = newerVoiceReply.stats?.ctxMax || ctxMax
  }
  // A newer compaction set aside for this branch was stored over whatever compaction this
  // reading was taken under: this branch's own (replaced by another branch's) or one it shared.
  // Either way the branch is now replayed in full, which can be several times the reading, and
  // a turn the engine refuses records no new one, so the reading alone never opens the gate.
  // The estimated size of that full history is a floor the reading must not undercut.
  if (compactedSinceReading && shown !== conv) {
    ctxUsed = Math.max(ctxUsed, estimateTokens(buildEngineMessages(shown, messages) as Array<{ role: string; content: string }>))
  }
  if (!shouldAutoCompact(ctxUsed, ctxMax)) return
  // ctxUsed is a measurement compaction never rewrites. A compaction applied after that reply
  // was measured (typically a manual Compact) has already acted on this reading — compacting
  // again would summarize the very tail it chose to keep. Same comparison as the context
  // meter's compactionIsNewerThanMeasurement (ChatScreen.tsx). Not when that compaction is set
  // aside for this branch (setAsideFrozenCut): it acts on nothing here, so the gate above (the
  // reading, raised to the full history's estimate) decides.
  // Known, accepted cost: `createdAt` is a reply's turn START, so after an auto-compaction INSIDE
  // a turn, that turn's (post-compaction) reading is skipped too — at most a one-turn delay.
  if (compactedSinceReading && shown === conv) return
  try { await emitCompactionEvent('start') } catch { /* a failing writer — same best-effort contract as the compaction call below */ }
  try {
    // The caller's snapshot, never a re-read — see compactConversation's `activeMessages`.
    const result = await compactConversation(d, convId, { ...opts, upstream, signal, activeMessages: messages })
    conv.compactionSummary = result.summary
    conv.compactionUpToMessageId = result.upToMessageId
    conv.compactionTokensBefore = result.tokensBefore
  } catch {
    // Best-effort — see doc comment above.
  }
  try { await emitCompactionEvent('end') } catch { /* a failing writer */ }
}
