// A chat's generated title: the side call after a reply (queued by chat-generation.ts, whose failure the side-work
// queue reports) and the direct call for a transcript that never went through the chat send (a Code session, an
// agent run), which reports its own failure (route-modules RTMD-C-013, RTMD-C-108).
import type { Deps } from '../deps'
import { VOICE_MESSAGE_PLACEHOLDER } from './chat-compaction'
import { type ChatUpstream, callChatUpstream } from './chat-upstream'
import { resolveChatUpstreamAfterHold } from './held-chat-model'
import { refusedAnswerError, reportFailedSideCall } from './side-work'

type TitleTurn = { role: string; content: unknown }

const TITLE_PROMPT = 'Generate a concise 3-6 word title for this conversation. Reply with ONLY the title — no quotes, no punctuation, no preamble. /no_think'
const TITLE_MAX_CHARS = 60
const TITLE_TIMEOUT_MS = 20_000

/** PURE: the last `n` actual conversation turns to ground title generation in, without the injected system prompt
 *  (capability boilerplate, persona and auto-memory facts): a model handed a hefty "what I know about you" block next
 *  to one short user turn often titled the chat off that instead of what was asked. */
export function recentTitleTurns(messages: TitleTurn[], n = 2): TitleTurn[] {
  return messages
    .filter((m) => m.role !== 'system')
    .slice(-n)
    .map(withoutVoiceClips)
}

/** A turn as the title request carries it: without its voice clips. The title is written from the reply, which is in
 *  the request too, so hearing the question again buys nothing. A turn that was only a clip is named as one. */
function withoutVoiceClips(m: TitleTurn): TitleTurn {
  if (!Array.isArray(m.content)) return m
  const parts = (m.content as Array<{ type?: unknown }>).filter((part) => part?.type !== 'input_audio')
  if (parts.length === m.content.length) return m
  return { ...m, content: parts.length > 0 ? parts : VOICE_MESSAGE_PLACEHOLDER }
}

/** Titles a chat still called "New chat" from its reply. Throws when the engine request fails or is refused (a status
 *  that is not 2xx), so its caller reports it; skips when this machine's engine is not running for a local title. */
export async function autoTitle(d: Deps, convId: string, prevMessages: TitleTurn[], assistantReply: string, upstream: ChatUpstream): Promise<void> {
  // A remote turn's title is generated on the host, which has its own model up; this machine's engine may be stopped.
  if (!upstream.remote && d.manager.status().state !== 'running') return
  const raw = await requestTitle(d, upstream, [...recentTitleTurns(prevMessages), { role: 'assistant', content: assistantReply.slice(0, 500) }, { role: 'user', content: TITLE_PROMPT }])
  const title = cleanTitle(raw) || firstWords(prevMessages)
  if (title && d.db.getConversation(convId)?.title === 'New chat') d.db.updateConversation(convId, { title })
}

/** The engine's title text. A low-priority afterthought: it takes the engine gate at 'bg', so any foreground chat or
 *  agent run preempts it, and releases it as soon as the call returns. A remote title takes no local slot. */
async function requestTitle(d: Deps, upstream: ChatUpstream, messages: TitleTurn[]): Promise<string> {
  const release = d.gate && !upstream.remote ? await d.gate.acquire('bg') : null
  let res: Response
  try {
    const body = { model: upstream.modelField, messages, stream: false, temperature: 0.3, max_tokens: 32, thinking_budget_tokens: 0, chat_template_kwargs: { enable_thinking: false } }
    res = await callChatUpstream(upstream, body, AbortSignal.timeout(TITLE_TIMEOUT_MS), undefined, d)
  } finally {
    release?.()
  }
  if (!res.ok) throw refusedAnswerError(res)
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
  return data.choices?.[0]?.message?.content ?? ''
}

/** The model's answer as a title: leaked reasoning, quotes and closing punctuation removed. */
function cleanTitle(raw: string): string {
  const answer = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  return answer
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/[.!?]+$/, '')
    .trim()
    .slice(0, TITLE_MAX_CHARS)
}

/** When the model gave nothing usable: the first words of the first user message. */
function firstWords(prevMessages: TitleTurn[]): string {
  const firstUser = prevMessages.find((m) => m.role === 'user')?.content
  if (typeof firstUser !== 'string') return ''
  return firstUser.replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ').slice(0, TITLE_MAX_CHARS)
}

/** Titles a conversation from its persisted transcript (Code sessions and agent runs, which do not go through the chat
 *  send). No-op unless the title is still the default and the setting is on. A failure is reported once with the side
 *  calls' line (kind `title`) and never rejects, so the caller's best-effort `void` call leaves nothing unhandled. */
export async function autoTitleFromConversation(d: Deps, convId: string): Promise<void> {
  try {
    await titleFromTranscript(d, convId)
  } catch (error) {
    reportFailedSideCall(convId, 'title', error)
  }
}

async function titleFromTranscript(d: Deps, convId: string): Promise<void> {
  const conv = d.db.getConversation(convId, true)
  if (conv?.title !== 'New chat' || !d.store.snapshot().daemon.autoGenerateTitles) return
  // Agent runs are always local (they run on this machine's filesystem). While that model is out for media generation
  // the title waits for it rather than being skipped (MGEN-C-031).
  const { resolved } = await resolveChatUpstreamAfterHold(d)
  if (!resolved.ok) return
  const msgs = (conv.messages ?? []).filter((m) => m.content).map((m) => ({ role: m.role, content: m.content }))
  if (!msgs.length) return
  const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant')
  await autoTitle(d, convId, msgs.slice(0, -1), typeof lastAssistant?.content === 'string' ? lastAssistant.content : '', resolved.upstream)
}
