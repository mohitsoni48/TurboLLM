// The voice turn (ADR-501 d5, arch §11.6): what a hands-free cascade turn sends. PURE. The daemon shapes that one
// turn; the stored conversation (agent, prompt, allow-list) is never changed, as with ADR-487's spoken reply.
import { BAKED_DATE_LINE, withCurrentDate } from './chat-compaction.js'
import type { Conversation } from './db.js'

/** The tools a spoken chat can use without a screen: look something up, read a page. No MCP tools, nothing that
 *  needs a confirm card or an approval answered by voice (ADR-500 D-11), no code. */
export const VOICE_TOOLS: readonly string[] = ['web_search', 'fetch_url']

/** Put before the conversation's own prompt on every voice turn. Wording is tuned in the live check, as ADR-487's
 *  SPOKEN_REPLY_HEAD was; tests pin the constant, not the prose. */
export const VOICE_REPLY_RULES =
  'You are talking with the user by voice: your reply is read aloud. Answer in one to three short spoken sentences ' +
  'unless they ask for more. Use plain sentences only: no markdown, lists, headings, tables, code, links, emoji or ' +
  'charts. Say numbers the way a person says them.'

/** The opening sentence of the chart and artifact capability text the page writes first (personas.ts). */
const TURBOLLM_CAPABILITY_OPENING = 'You are running inside TurboLLM, a local-first AI chat app.'

/** The agent's and the user's part of a stored system prompt, without TurboLLM's chart and artifact capability text.
 *  The page writes that text first, then the date line, so a prompt that opens with it keeps only what follows the
 *  first baked date line. Any other prompt (a custom agent's, one edited in Thread settings, Lite's) is kept whole. */
export function voicePersona(storedPrompt: string): string {
  if (!storedPrompt.startsWith(TURBOLLM_CAPABILITY_OPENING)) return storedPrompt
  // A non-global copy: the shared regex has the g flag, which keeps lastIndex between searches (PL-4).
  const dateLine = new RegExp(BAKED_DATE_LINE.source, 'm').exec(storedPrompt)
  if (!dateLine) return storedPrompt
  return storedPrompt.slice(dateLine.index + dateLine[0].length).trim()
}

/** VOICE_REPLY_RULES, then voicePersona(conv.systemPrompt), then today's date last, so the prefix stays stable.
 *  A blank prompt still gets the rules. */
export function voiceSystemPrompt(conv: Pick<Conversation, 'systemPrompt'>, now?: Date): string {
  const persona = voicePersona(conv.systemPrompt)
  return withCurrentDate(persona ? `${VOICE_REPLY_RULES}\n\n${persona}` : VOICE_REPLY_RULES, now)
}

/** Which tools a voice turn offers: VOICE_TOOLS the conversation's agent allows (undefined allow-list = both; Blank's
 *  [] = none). Skill tools (save_skill) are never offered on a voice turn. */
export function voiceToolAllowed(allowedTools: readonly string[] | undefined, name: string): boolean {
  return VOICE_TOOLS.includes(name) && (allowedTools === undefined || allowedTools.includes(name))
}
