// Auto-memory extraction (Release 3): durable facts extracted from the user's own chat
// messages, injected into future NEW conversations. Mirrors autoTitle's out-of-band
// inference pattern (chat-routes.ts) but is fed a single clean string, never conversation
// history, attachments, or tool output — the strongest form of the "don't leak anything
// but the user's own words" guarantee.
import type { Deps } from '../deps'
import { callChatUpstream, type ChatUpstream } from './chat-upstream'
import { refusedAnswerError } from './side-work'

const MIN_LENGTH = 12
const MAX_FACTS_PER_TURN = 5
const MAX_FACT_LENGTH = 200

/** How many of the newest facts a new one is checked against for duplicates. Bounded so each
 *  extraction costs the same however many facts have piled up; a repeat of a fact older than
 *  this window is stored again, which the user can delete like any other. */
export const MEMORY_DEDUPE_WINDOW = 500

function extractionPrompt(userText: string): string {
  return `Extract any durable personal facts the user stated about themselves in the message below — the kind of thing worth remembering for future conversations (name, role/job, location, preferences, hardware/software setup, ongoing projects, goals, recurring constraints).

Rules:
- Only use what the user explicitly said about themselves in THIS message. Never infer, guess, or invent.
- Skip one-off requests, questions, opinions about the current topic, or anything not durable (e.g. "I'm tired today" is not durable; "I work as a nurse" is).
- Each fact must be a short, self-contained sentence (max ~15 words) that makes sense with no other context.
- If there are no durable personal facts, reply with exactly: NONE
- Otherwise reply with ONLY a list, one fact per line, each line starting with "- ". No preamble, no explanation, nothing else.

User's message:
"""
${userText.slice(0, 2000)}
"""`
}

// Filler words common to first-person fact statements ("I live in X", "my name is Y") —
// stripped before the Jaccard comparison below, since two DIFFERENT facts of the same
// shape (e.g. "I live in Paris" vs "I live in Berlin") share every word except the one
// that actually matters, which otherwise pushes their overlap over the dedup threshold.
const FACT_STOPWORDS = new Set([
  'i', 'a', 'an', 'the', 'is', 'am', 'are', 'was', 'were', 'in', 'on', 'at',
  'as', 'my', 'of', 'to', 'for', 'and', 'or', 'with',
])

/** Cheap, pure string-similarity dedup — no second model call. Duplicate if either
 *  string contains the other, or word-overlap (Jaccard) over CONTENT words is high. */
export function isDuplicateFact(existing: string[], candidate: string): boolean {
  const norm = (s: string) => s.toLowerCase().trim().replace(/[.!?]+$/, '')
  const contentWords = (s: string) => new Set(s.split(/\s+/).filter((w) => w && !FACT_STOPWORDS.has(w)))
  const c = norm(candidate)
  if (!c) return true
  for (const e of existing) {
    const ne = norm(e)
    if (!ne) continue
    if (ne.includes(c) || c.includes(ne)) return true
    const ws1 = contentWords(ne)
    const ws2 = contentWords(c)
    const intersection = [...ws1].filter((w) => ws2.has(w)).length
    const union = new Set([...ws1, ...ws2]).size
    if (union > 0 && intersection / union >= 0.6) return true
  }
  return false
}

function parseFacts(raw: string): string[] {
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim() // strip any leaked reasoning
  if (!cleaned || /^none$/i.test(cleaned)) return []
  return cleaned
    .split('\n')
    .map((l) => l.replace(/^[-*•]\s*/, '').trim())
    .filter((l) => l.length > 0 && l.length <= MAX_FACT_LENGTH)
    .slice(0, MAX_FACTS_PER_TURN)
}

/** A side call after a reply: extract durable facts from a just-sent user message and persist any new
 *  (non-duplicate) ones. Throws when the engine request fails or is refused (a status that is not 2xx): the side-work
 *  queue reports it once and goes on, so it never surfaces to the user or affects the chat response. */
export async function extractMemoryFacts(d: Deps, convId: string, userText: string, upstream: ChatUpstream): Promise<void> {
  if (userText.trim().length < MIN_LENGTH) return
  // Local-engine readiness is only a precondition for a LOCAL extraction. A remote turn
  // runs on the host, which has its own model up; gating on this machine's engine would
  // silently disable memory for every conversation held with a linked machine.
  if (!upstream.remote && d.manager.status().state !== 'running') return

  // Low-priority afterthought, same as autoTitle: acquire the engine gate at 'bg' so any
  // foreground chat or agent run preempts it, and release as soon as the call returns.
  // A remote extraction takes no local slot — it touches no local engine (I-3).
  const release = d.gate && !upstream.remote ? await d.gate.acquire('bg') : null
  let res: Response
  try {
    res = await callChatUpstream(upstream, {
      model: upstream.modelField,
      messages: [{ role: 'user', content: extractionPrompt(userText) }],
      stream: false,
      temperature: 0.2,
      max_tokens: 200,
      thinking_budget_tokens: 0,
      chat_template_kwargs: { enable_thinking: false },
    }, AbortSignal.timeout(20_000), undefined, d)
  } finally {
    release?.()
  }
  if (!res.ok) throw refusedAnswerError(res)
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
  const facts = parseFacts(data.choices?.[0]?.message?.content ?? '')
  if (!facts.length) return

  const existing = d.db.recentMemoryFactTexts(MEMORY_DEDUPE_WINDOW)
  for (const fact of facts) {
    if (isDuplicateFact(existing, fact)) continue
    d.db.addMemoryFact({ factText: fact, sourceConvId: convId })
    existing.push(fact)
  }
}
