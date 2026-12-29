// Anthropic ↔ OpenAI message translation (spec 06 §2).
import { randomUUID } from 'node:crypto'
import { isJsonObject } from './jev-serving'

// ─── Anthropic request types ───────────────────────────────────────────────

type ASystem = string | Array<{ type: string; text?: string }>
type ABlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } | { type: 'url'; url: string } | { type: 'file'; file_id: string } }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  // `is_error` is the client's own verdict on whether the call it was asked to make actually
  // succeeded — set when the tool threw, when its preconditions failed (an `Edit` whose
  // `old_string` wasn't found or wasn't unique, the single most common local-model tool
  // failure), or when the user declined it at a permission prompt. Optional and absent on
  // success, per the Anthropic API. It is not used in translation (OpenAI's `role:'tool'`
  // message has no equivalent field) — it exists here because it is the ONLY signal the daemon
  // ever gets about whether a terminal-agent CLI's edit really landed, which gateway.ts's
  // coding-activity attribution correlates against before crediting anything.
  | { type: 'tool_result'; tool_use_id: string; is_error?: boolean; content: string | Array<{ type: string; text?: string }> }
  // A document's source: a base64 PDF, a URL of one, a Files API id, plain text, or text and image blocks
  // ('content'). Only the last two are text an engine can be given.
  | { type: 'document'; source: ADocumentSource; title?: string; context?: string }
type ADocumentSource =
  | { type: 'text'; media_type?: string; data: string }
  | { type: 'content'; content: string | Array<{ type: string; text?: string; source?: { type: string; media_type?: string; data?: string } }> }
  | { type: 'base64' | 'url' | 'file'; media_type?: string; data?: string; url?: string; file_id?: string }
// 'system' is undocumented but real: Claude Code injects hook context (e.g. SessionStart)
// as a `role:'system'` entry directly into `messages`, not just via the top-level `system`
// field — mapToOpenAI folds every one of these into a single leading system message (see there).
type AMessage = { role: 'user' | 'assistant' | 'system'; content: string | ABlock[] }

export interface AnthropicRequest {
  model?: string
  messages: AMessage[]
  system?: ASystem
  max_tokens?: number
  temperature?: number
  top_p?: number
  top_k?: number
  stop_sequences?: string[]
  stream?: boolean
  tools?: Array<{ name: string; description?: string; input_schema: Record<string, unknown> }>
  tool_choice?: { type: 'auto' | 'any' | 'tool' | 'none'; name?: string }
  // 'enabled' with an explicit budget_tokens is the documented shape; 'adaptive' (no
  // budget_tokens, plus a display field) is a real shape confirmed live from Claude
  // Code (2026-07-23) — apart from 'disabled' (the explicit off switch), the type value isn't
  // branched on below, only budget_tokens' presence/validity, so any thinking-enabled type
  // string is accepted.
  thinking?: { type: string; budget_tokens?: number; display?: string }
  metadata?: unknown
}

// ─── Mapping: Anthropic → OpenAI ──────────────────────────────────────────

/** JSON-Schema keywords stripped before forwarding a tool schema to the engine. All of them are
 *  pure *validation* hints — none changes which values are structurally valid — but llama.cpp's
 *  JSON-schema-to-grammar converter compiles every one of them into GBNF, where they cause parse
 *  failures that kill tool-calling for the ENTIRE request (a 400 "Failed to initialize samplers:
 *  failed to parse grammar"), not just the offending field. Two distinct failure modes, both hit
 *  live against Ornith 1.0 35B:
 *
 *  1. Invalid GBNF output — `format` (e.g. `format: 'date'` emits regex-style `\d` escapes GBNF
 *     doesn't support) and `pattern` (an arbitrary caller-supplied regex, a strictly bigger risk
 *     since any construct that doesn't translate cleanly — backreferences, lookaheads, unicode
 *     classes — fails the same way via a different tool each time).
 *
 *  2. Grammar-size explosion — the bound keywords compile into GBNF `{m,n}` repetition operators
 *     and enormous digit-range rules, and llama.cpp guards on rule-complexity × repetition
 *     ("number of rules that are going to be repeated multiplied by the new repetition exceeds
 *     sane defaults"). `maxItems: 255` becomes `(item){0,255}`; `maxLength: 255` becomes
 *     `char{1,255}`; `maximum: 9007199254740991` becomes a SINGLE rule thousands of elements
 *     long, densely nested with `[0-9]{15}`. That guard is reached far sooner than the numbers
 *     suggest on models whose chat template uses an XML tool-call format (Qwen3-Coder-style
 *     `<parameter=name>…</parameter>`, which Ornith/Qwen3.6 uses): llama.cpp emits a
 *     character-by-character "match until `</parameter>`" state machine per string argument, so
 *     a realistic Claude Code tool set (built-ins + MCP servers) already sits at ~5k rules
 *     BEFORE any repetition is applied. Measured on the real failing request: 3,822 of 5,127
 *     rules were those per-argument state machines. */
const UNSUPPORTED_SCHEMA_KEYWORDS = new Set([
  'format',
  'pattern',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
])

/** Keys whose VALUE is a map of caller-chosen NAME -> schema, rather than a schema itself. Their
 *  keys are parameter names and must never be filtered as though they were schema keywords.
 *
 *  Missing this distinction silently deleted tool parameters: the strip below matched by key at
 *  every depth, so a tool with a parameter literally named `pattern` lost that parameter outright.
 *  That is not hypothetical — Claude Code's own Grep tool takes a REQUIRED `pattern` argument, and
 *  `format`/`maximum`/`minimum` are equally ordinary parameter names. Measured before the fix: a
 *  Grep-shaped schema carrying {pattern, path, format, maximum} reached the engine as {path}
 *  alone, while `required: ["pattern"]` still referenced the property that had just been removed —
 *  an internally contradictory schema advertising a tool the model cannot correctly call. */
const SCHEMA_NAME_MAP_KEYS = new Set(['properties', 'patternProperties', '$defs', 'definitions'])

function stripUnsupportedSchemaKeywords(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(stripUnsupportedSchemaKeywords)
  if (schema && typeof schema === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
      if (UNSUPPORTED_SCHEMA_KEYWORDS.has(key)) continue
      out[key] = SCHEMA_NAME_MAP_KEYS.has(key) ? stripSchemaNameMap(value) : stripUnsupportedSchemaKeywords(value)
    }
    return out
  }
  return schema
}

/** Recurse a name -> schema map: every NAME is kept verbatim (it's the caller's parameter name),
 *  and each VALUE goes through the normal strip, so bound keywords INSIDE a parameter's own schema
 *  are still removed — `properties: { pattern: { type: 'string', maxLength: 2000 } }` keeps the
 *  `pattern` parameter and drops its `maxLength`. */
function stripSchemaNameMap(map: unknown): unknown {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return stripUnsupportedSchemaKeywords(map)
  const out: Record<string, unknown> = {}
  for (const [name, sub] of Object.entries(map as Record<string, unknown>)) {
    out[name] = stripUnsupportedSchemaKeywords(sub)
  }
  return out
}

/** An image block's part in an OpenAI request. */
function imagePart(source: { media_type?: string; data?: string }): Record<string, unknown> {
  return { type: 'image_url', image_url: { url: `data:${source.media_type};base64,${source.data}` } }
}

/** A block no engine can be given: why (the 400 /v1/messages answers when the turn being answered holds nothing else)
 *  and the note the turn carries in its place otherwise, so that the model still sees the turn and what was in it. */
type Unsendable = { error: string; note: string }
const unreadable = (what: string) => `[${what} was attached here; this local model cannot read it]`

/** What a user turn's block (other than a tool_result) becomes in the OpenAI request, or, for one no engine can be
 *  given, why and the note that stands for it. The mapping dropped every block it did not know (a `document`, a
 *  `search_result`), and a turn of only those vanished, so the model answered the turn before it, or (LiteRT-LM) the
 *  request was refused as continuing a reply. A document whose source is text is sent as text; a PDF is not. */
function userBlockParts(b: ABlock): { parts: Record<string, unknown>[] } | Unsendable {
  if (!b || typeof b !== 'object') return { error: 'a content block must be an object.', note: '[a malformed content block was here; this local model cannot read it]' }
  if (b.type === 'text') return { parts: [{ type: 'text', text: b.text }] }
  if (b.type === 'image') {
    // A URL is not handed on for llama-server to download: that would let any gateway caller make this machine fetch an
    // address of its choosing, outside fetch_url's SSRF policy. It is refused with the other non-base64 sources.
    if (b.source?.type !== 'base64') return { error: `an \`image\` block with a ${typeof b.source?.type === 'string' ? b.source.type : 'missing'} source cannot be sent to a local model: send it base64.`, note: unreadable('an image') }
    return { parts: [imagePart(b.source)] }
  }
  if (b.type === 'document') {
    const src = b.source as ADocumentSource | undefined
    const lead = [b.title, b.context].filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    const asText = (text: string) => ({ type: 'text', text: [...lead, text].join('\n\n') })
    if (src?.type === 'text' && typeof src.data === 'string') return { parts: [asText(src.data)] }
    if (src?.type === 'content') {
      if (typeof src.content === 'string') return { parts: [asText(src.content)] }
      const parts: Record<string, unknown>[] = []
      for (const inner of Array.isArray(src.content) ? src.content : []) {
        if (inner?.type === 'text') parts.push({ type: 'text', text: inner.text ?? '' })
        else if (inner?.type === 'image' && inner.source?.type === 'base64') parts.push(imagePart(inner.source))
        else return { error: `a document's content holds a \`${inner?.type}\` block, which this gateway cannot send to a local model (text and base64 image blocks only).`, note: unreadable('a document') }
      }
      if (lead.length > 0) parts.unshift({ type: 'text', text: lead.join('\n\n') })
      return { parts }
    }
    const kind = typeof src?.type === 'string' ? src.type : 'missing'
    const pdf = kind === 'base64' && (src?.media_type ?? 'application/pdf') === 'application/pdf'
    return {
      error: `a \`document\` block with a ${kind} source cannot be sent to a local model: this gateway reads documents only as text. Send its text instead, as a text block or a document with a text source.`,
      note: unreadable(pdf ? 'a PDF document' : 'a document'),
    }
  }
  const type = (b as { type?: unknown }).type
  return {
    error: `a \`${type}\` content block cannot be sent to a local model through this gateway (it takes text, image, document and tool_result blocks in a user turn).`,
    note: `[a ${typeof type === 'string' ? type : 'content'} block was here; this local model cannot read it]`,
  }
}

/** The index of the user turn the reply answers: the last one (an assistant prefill may follow it), or -1. */
function answeredTurn(messages: AnthropicRequest['messages']): number {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]?.role === 'user') return i
  return -1
}

/** Why the request cannot be read at all, or null: a list the gateway walks is not one, or holds a null. Each of these
 *  threw on the way to the engine, a bare 500. A block of another wrong type is left to userBlockParts. */
export function anthropicShapeError(req: AnthropicRequest): string | null {
  const isList = (v: unknown): v is unknown[] => Array.isArray(v) && !v.includes(null)
  if (!Array.isArray(req.messages)) return 'messages: an array of messages is required.'
  for (const [i, msg] of (req.messages as unknown[]).entries()) {
    if (!isJsonObject(msg)) return `messages.${i}: a message must be an object.`
    const content = msg.content
    if (typeof content === 'string') continue
    if (!Array.isArray(content)) return `messages.${i}.content: must be a string or an array of content blocks.`
    for (const [j, b] of content.entries()) {
      if (b === null) return `messages.${i}.content.${j}: a content block must be an object.`
      if (b.type === 'tool_result' && b.content != null && typeof b.content !== 'string' && !isList(b.content)) {
        return `messages.${i}.content.${j}.content: must be a string or an array of content blocks.`
      }
    }
  }
  if (req.system && typeof req.system !== 'string' && !isList(req.system)) return 'system: must be a string or an array of text blocks.'
  if (req.tools != null && !isList(req.tools)) return 'tools: must be an array of tool objects.'
  return null
}

/** Why /v1/messages (and count_tokens) must refuse the request's content, as Anthropic's API would or because no
 *  engine can be given it, or null. A user turn whose content array is empty is refused as the API refuses it. A block
 *  userBlockParts cannot map is refused, naming it, only when it is in the turn the reply answers and that turn holds
 *  nothing an engine can take: otherwise it goes as a note saying what was there. In an earlier turn a refusal would
 *  end the conversation, since every later request carries the turn again. Beside a tool_result, text or another
 *  sendable block it would too: an agent CLI's Read of a PDF puts the PDF beside the Read's tool_result, and such a
 *  client keeps no assistant turn for an error and adds the next prompt to the refused turn, so it stayed the last
 *  and was refused again on every prompt after it. Checked before anything routes or swaps a model. */
export function anthropicContentError(req: AnthropicRequest): string | null {
  const shapeError = anthropicShapeError(req)
  if (shapeError) return shapeError
  const answered = answeredTurn(req.messages)
  for (const [i, msg] of req.messages.entries()) {
    if (msg?.role !== 'user' || !Array.isArray(msg.content)) continue
    if (msg.content.length === 0) return `messages.${i}: all messages must have non-empty content except for the optional final assistant message`
    if (i !== answered) continue
    let refusal: string | null = null
    let sendable = false
    for (const [j, b] of msg.content.entries()) {
      if (b?.type === 'tool_result') {
        sendable = true
        continue
      }
      const mapped = userBlockParts(b)
      if ('error' in mapped) refusal ??= `messages.${i}.content.${j}: ${mapped.error}`
      else if (mapped.parts.length > 0) sendable = true
    }
    if (refusal && !sendable) return refusal
  }
  return null
}

/** A tool_result's content as its tool message's text: its text blocks, and a document in its text or as the note
 *  saying what was there (an agent CLI's Read of a PDF returns the PDF there, beside a line of text, and the model,
 *  told nothing, answered as if it had read it). An image in a tool_result is left out, as before. */
function toolResultText(content: Array<{ type: string; text?: string }> | undefined): string {
  const out: string[] = []
  for (const x of content ?? []) {
    if (x.type === 'text') out.push(x.text ?? '')
    else if (x.type === 'document') {
      const mapped = userBlockParts(x as ABlock)
      if ('note' in mapped) out.push(mapped.note)
      else for (const part of mapped.parts) if (part.type === 'text') out.push(part.text as string)
    }
  }
  return out.join('\n')
}

/** Thrown by mapToOpenAI for content anthropicContentError refuses, for a caller that did not check it first. */
export class AnthropicContentError extends Error {}

export function mapToOpenAI(req: AnthropicRequest): Record<string, unknown> {
  const refused = anthropicContentError(req)
  if (refused) throw new AnthropicContentError(refused)
  const messages: Record<string, unknown>[] = []

  // Collect EVERY system-role text into ONE combined message at index 0 — Claude Code sometimes
  // injects a role:'system' entry directly into `messages` (e.g. a SessionStart-hook context
  // block) IN ADDITION to the top-level `system` field. Emitting each at its own original position
  // (the prior behavior) produced an array like [system, user, assistant, system, ...] — a strict
  // jinja chat template (Qwen3.6/Ornith) rejects that outright with `raise_exception('System
  // message must be at the beginning')`, a real 400 hit live via a terminal-agent Claude Code
  // session. Folding every system-role text into one leading message satisfies that constraint
  // for any template while dropping no content.
  const systemParts: string[] = []
  if (req.system) {
    const text =
      typeof req.system === 'string'
        ? req.system
        : req.system
            .filter((b) => b.type === 'text')
            .map((b) => (b as { text?: string }).text ?? '')
            .join('\n')
    if (text) systemParts.push(text)
  }
  for (const msg of req.messages) {
    if (msg.role !== 'system') continue
    const raw = msg.content
    const text =
      typeof raw === 'string'
        ? raw
        : raw.filter((b) => b.type === 'text').map((b) => (b as { text?: string }).text ?? '').join('\n')
    if (text) systemParts.push(text)
  }
  if (systemParts.length > 0) messages.push({ role: 'system', content: systemParts.join('\n\n') })

  for (const msg of req.messages) {
    if (msg.role === 'system') continue // already folded into the single leading system message above
    const raw = msg.content
    if (typeof raw === 'string') {
      messages.push({ role: msg.role, content: raw })
      continue
    }

    if (msg.role === 'user') {
      const toolResults: Record<string, unknown>[] = []
      const parts: unknown[] = []
      for (const b of raw) {
        if (b.type === 'tool_result') {
          const text = typeof b.content === 'string' ? b.content : toolResultText(b.content)
          toolResults.push({ role: 'tool', tool_call_id: b.tool_use_id, content: text })
        } else {
          const mapped = userBlockParts(b)
          // An unsendable block goes as its note (anthropicContentError refused a turn that would carry nothing else).
          if ('parts' in mapped) parts.push(...mapped.parts)
          else parts.push({ type: 'text', text: mapped.note })
        }
      }
      // tool results must precede text parts (spec)
      messages.push(...toolResults)
      if (parts.length > 0) {
        const content =
          parts.length === 1 && (parts[0] as { type: string }).type === 'text'
            ? (parts[0] as { text: string }).text
            : parts
        messages.push({ role: 'user', content })
      }
    } else {
      let text = ''
      const toolCalls: unknown[] = []
      for (const b of raw) {
        if (b.type === 'text') text += b.text
        else if (b.type === 'tool_use')
          toolCalls.push({
            id: b.id,
            type: 'function',
            function: { name: b.name, arguments: JSON.stringify(b.input) },
          })
      }
      const m: Record<string, unknown> = { role: 'assistant' }
      if (text) m.content = text
      if (toolCalls.length) m.tool_calls = toolCalls
      messages.push(m)
    }
  }

  const oai: Record<string, unknown> = {
    model: req.model ?? 'local',
    messages,
    stream: req.stream ?? false,
    max_tokens: req.max_tokens,
    // Reuse the cached KV prefix across turns. Agentic clients (Claude Code) resend a
    // large, stable system+tools prefix every turn; without prefix reuse the engine
    // reprocesses all of it each time, which is the dominant cost on a local model.
    cache_prompt: true,
  }
  if (req.stream) {
    oai.stream_options = { include_usage: true }
    // Ask llama-server for prompt-processing progress so the engine card can show a
    // live prefill % for gateway (Claude Code) traffic, same as in-app chat. These
    // progress chunks are consumed during translation and never reach the client.
    oai.return_progress = true
  }
  if (req.temperature != null) oai.temperature = req.temperature
  if (req.top_p != null) oai.top_p = req.top_p
  if (req.top_k != null) oai.top_k = req.top_k
  if (req.stop_sequences?.length) oai.stop = req.stop_sequences
  // SERVER tools (`{type:'web_search_20260209', name:'web_search'}` and friends) are executed by
  // the API PROVIDER, not by the model, and carry no `input_schema` at all. Forwarding one to the
  // engine produced a function with `parameters: undefined` — a tool the model can see and "call"
  // but that has no arguments and nothing behind it, which is exactly how Claude Code's WebSearch
  // came back empty every time (gateway.ts intercepts `web_search_*` before this and answers it
  // for real; anything else must simply not reach the engine). Identified by having a `type` and
  // no `input_schema`, so a normal client function tool can never be caught by this.
  const clientTools = (req.tools ?? []).filter((t) => {
    const raw = t as unknown as { type?: string; input_schema?: unknown }
    return !(typeof raw.type === 'string' && raw.input_schema == null)
  })
  if (clientTools.length) {
    oai.tools = clientTools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: stripUnsupportedSchemaKeywords(t.input_schema) },
    }))
    const tc = req.tool_choice
    // {type:'none'} (the client wants text, not a call) is OpenAI's 'none'; it became a forced call of a function with
    // no name, which an engine that cannot force one (LiteRT-LM) refuses.
    if (tc)
      oai.tool_choice =
        tc.type === 'auto'
          ? 'auto'
          : tc.type === 'none'
            ? 'none'
            : tc.type === 'any'
              ? 'required'
              : { type: 'function', function: { name: tc.name } }
  }
  // Forward the caller's extended-thinking budget to the field the engine's sampler
  // actually reads (thinking_budget_tokens — mirrors chat-routes.ts's runGeneration).
  // Without this, a client with thinking enabled got no budget at all — the local
  // model reasoned unconstrained and could exhaust the entire max_tokens on thinking,
  // leaving zero tokens for the actual answer (a real "no response" bug, not a timeout
  // or crash — the request succeeds, it just never reaches visible text).
  //
  // Two real shapes seen in the wild, both must be handled:
  //  - {type:'enabled', budget_tokens:N} — an explicit budget; honor it exactly.
  //  - {type:'adaptive', ...} (Claude Code's actual request, confirmed live 2026-07-23:
  //    max_tokens 32000, thinking:{type:'adaptive',display:'omitted'}, no budget_tokens
  //    at all) — the client deliberately left the budget to the server/model. Real
  //    Anthropic models cap their own adaptive reasoning sensibly; a local model has no
  //    such built-in restraint, so leaving thinking_budget_tokens unset here reproduced
  //    the exact bug (thinking consumed the entire 32000-token budget, twice in a row,
  //    with zero tokens ever reaching visible text). Any thinking type with no usable
  //    budget_tokens gets a conservative default: half of max_tokens, guaranteeing the
  //    other half survives for the actual answer regardless of how verbose the model's
  //    reasoning is.
  // {type:'disabled'} is the protocol's explicit off switch, not a budget-less "on": say off the
  // way every other off in the daemon does (budget 0 plus enable_thinking false, as gateway.ts's
  // thinkingOff branch), or a model that thinks by default keeps reasoning on half of max_tokens.
  if (req.thinking?.type === 'disabled') {
    oai.thinking_budget_tokens = 0
    oai.chat_template_kwargs = { enable_thinking: false }
  } else if (req.thinking) {
    const requested = req.thinking.budget_tokens
    const hasMaxTokens = Number.isFinite(req.max_tokens) && (req.max_tokens ?? 0) > 0
    if (Number.isFinite(requested) && (requested ?? 0) > 0) {
      // `req.max_tokens` here already reflects the server-side maxTokens cap applied in
      // gateway.ts (clampMaxTokens runs before mapToOpenAI) — but the caller's requested
      // budget does not know about that cap. An explicit budget >= the (possibly-clamped)
      // max_tokens can reintroduce this exact bug via the explicit-budget path: thinking
      // consumes the whole capped response, leaving nothing for the actual answer. Bound
      // it to the same half-of-max_tokens invariant the no-budget default already relies on.
      oai.thinking_budget_tokens = hasMaxTokens
        ? Math.min(requested!, Math.floor(req.max_tokens! / 2))
        : requested
    } else if (hasMaxTokens) {
      oai.thinking_budget_tokens = Math.floor(req.max_tokens! / 2)
    }
  }
  return oai
}

// ─── Reasoning extraction ──────────────────────────────────────────────────

// Extract <think>…</think> from content leading edge (spec 06 §3).
function extractThinkTag(content: string): { thinking: string; content: string } {
  const m = content.match(/^\s*<think>([\s\S]*?)<\/think>\s*/i)
  if (!m) return { thinking: '', content }
  return { thinking: (m[1] ?? '').trim(), content: content.slice(m[0].length) }
}

// ─── Mapping: OpenAI response → Anthropic ─────────────────────────────────

const FINISH: Record<string, string> = {
  stop: 'end_turn',
  length: 'max_tokens',
  tool_calls: 'tool_use',
  content_filter: 'end_turn',
}

export function mapFromOpenAI(oai: Record<string, unknown>, modelName: string): Record<string, unknown> {
  const choices = (oai.choices as Array<{ message?: Record<string, unknown>; finish_reason?: string }>) ?? []
  const choice = choices[0] ?? {}
  const msg = (choice.message ?? {}) as Record<string, unknown>
  const blocks: unknown[] = []

  let reasoning = (msg.reasoning_content as string | null | undefined) ?? ''
  let content = (msg.content as string | null | undefined) ?? ''

  // Fall back to <think> tag extraction if no reasoning_content
  if (!reasoning && content) {
    const ex = extractThinkTag(content)
    reasoning = ex.thinking
    content = ex.content
  }

  if (reasoning) blocks.push({ type: 'thinking', thinking: reasoning })
  if (content) blocks.push({ type: 'text', text: content })

  for (const tc of (msg.tool_calls as Array<{ id: string; function: { name: string; arguments: string } }> ?? [])) {
    let input: unknown
    try {
      input = JSON.parse(tc.function.arguments)
    } catch {
      input = { _raw: tc.function.arguments }
    }
    blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input })
  }

  const usage = oai.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined
  return {
    id: `msg_${randomUUID().replace(/-/g, '')}`,
    type: 'message',
    role: 'assistant',
    model: modelName,
    content: blocks,
    stop_reason: FINISH[choice.finish_reason ?? 'stop'] ?? 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: usage?.prompt_tokens ?? 0, output_tokens: usage?.completion_tokens ?? 0 },
  }
}

// ─── Streaming: OAI SSE → Anthropic SSE events ────────────────────────────

export type SseEvent = { event: string; data: string }

type OAIDelta = {
  content?: string | null
  reasoning_content?: string | null
  tool_calls?: Array<{
    index: number
    id?: string
    function?: { name?: string; arguments?: string }
  }>
}

/** Final usage observed while translating a stream (B4 session stats). `promptTps`/`genTps` are
 *  the ENGINE's own per-phase rates (llama.cpp's `timings.prompt_per_second` /
 *  `predicted_per_second`), passed through untouched — undefined when the engine reported none.
 *  They exist here because prefill and decode are sequential phases: deriving either rate from
 *  the request's total wall-clock understates it by however long the other phase took (ADR-300). */
export type StreamUsage = { inputTokens: number; outputTokens: number; promptTps?: number; genTps?: number }

/** Live per-request progress published to the engine card while translating a
 *  gateway stream. Mirrors the manager's LiveGen shape without importing it. */
export type LiveProgress = { phase: 'prompt' | 'gen'; pct: number; outputTokens: number }

/** One fully-reassembled tool call observed while translating a stream. The engine emits a call
 *  as a RUN of deltas sharing one `tool_calls[].index` — the first carries `id`/`function.name`,
 *  every later one only a fragment of `function.arguments` — so neither the name nor the parsed
 *  input exists at any single point in the loop below; both have to be accumulated across the
 *  whole run and finalised at the end. The `input_json_delta` chunks the client receives are the
 *  raw fragments, deliberately forwarded unbuffered so the CLI can render a call as it arrives;
 *  this type is the side-channel copy for observers that need the WHOLE call (gateway.ts's Code
 *  session attribution — a terminal-launched CLI applies its edits in its own subprocess and
 *  never reports back, so the request stream is the only place the daemon ever sees them). */
export type StreamToolCall = { id: string; name: string; input: unknown }

// ── Keep-alive pings during a slow prefill (founder-reported: "Waiting for API response,
// retrying in <n> minutes") ─────────────────────────────────────────────────────────────────
// Claude Code's own idle-stream watchdog shows that banner (and eventually retries the whole
// request) once 20 SECONDS pass with no bytes at all on the response stream — confirmed against
// the CLI's own docs/issue reports, not assumed. The real Anthropic API avoids this by sending
// periodic `event: ping` SSE frames during long-running turns; this gateway sent NONE, so any
// local-model prefill over 20s (common — a large or uncached prompt on consumer hardware
// routinely takes tens of seconds before the first output token) looked identical to a stalled
// connection from the CLI's point of view, even though the engine was working the whole time.
// Comfortably under the 20s threshold so a ping always lands well before the watchdog fires.
export const DEFAULT_PING_INTERVAL_MS = 10_000

/** Resolves `'data'` once `pending` settles (success OR failure — a rejection is surfaced by the
 *  caller's own subsequent `await pending`, not swallowed here), or `'ping'` after `ms` if it
 *  hasn't settled yet. Pure/exported so the keep-alive decision is unit-testable without a real
 *  slow stream. Never leaks its timer: cleared on whichever path resolves first. */
export function waitOrPing(pending: Promise<unknown>, ms: number): Promise<'data' | 'ping'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('ping'), ms)
    pending.then(
      () => { clearTimeout(timer); resolve('data') },
      () => { clearTimeout(timer); resolve('data') },
    )
  })
}

/** Generalizes streamToAnthropic's own fixed-schedule ping loop (see the ADR-342 postmortem
 *  below) to ANY long-running wait, not just a stream read — gateway.ts uses this to keep a
 *  client's connection alive while queued for an engine slot (up to 600s, ADR-347) and while
 *  waiting on `fetch()` to the engine, both of which are just as silent to the client as a slow
 *  prefill and were invisible to the original ping fix, which only covered the read loop AFTER
 *  the engine had already accepted the request. Same fixed-cadence-from-start reasoning: a
 *  schedule that resets on every settle-check would starve under a `pending` that itself emits
 *  frequent progress, though callers here don't have that failure mode today. Resolves/rejects
 *  exactly as `pending` does; `emitPing` fires each time the deadline elapses first.
 *
 *  `onOrphan`, if given, fires if `emitPing` itself throws (the client connection is gone, so the
 *  wait can't usefully continue) and `pending` goes on to resolve anyway — e.g. gateway.ts's
 *  `d.gate.acquire()` grants an engine slot to a caller who has already given up. Rethrowing
 *  immediately here would silently ABANDON that grant: nothing would ever call the returned
 *  release function, permanently shrinking the daemon's effective concurrency by one for its
 *  whole remaining life (GenerationGate's own `drain()` doc comment calls out exactly this
 *  failure class). `onOrphan` lets the caller drain whatever `pending` eventually produces
 *  instead (review-caught, ADR-347 follow-up) — omit it for a `pending` with nothing to drain
 *  (e.g. a plain `fetch()`, where an orphaned Response can just be garbage-collected). */
export async function pingWhilePending<T>(
  pending: Promise<T>,
  emitPing: () => Promise<void> | void,
  pingIntervalMs: number = DEFAULT_PING_INTERVAL_MS,
  onOrphan?: (value: T) => void,
): Promise<T> {
  pending.catch(() => {}) // same unhandled-rejection guard as the loop below — see anthropic.ts:481-492's comment
  let nextPingAt = Date.now() + pingIntervalMs
  while (true) {
    const remaining = Math.max(0, nextPingAt - Date.now())
    const outcome = remaining === 0 ? 'ping' : await waitOrPing(pending, remaining)
    if (outcome === 'ping') {
      try {
        await emitPing()
      } catch (e) {
        if (onOrphan) pending.then(onOrphan).catch(() => {})
        throw e
      }
      nextPingAt = Date.now() + pingIntervalMs
      continue
    }
    return pending
  }
}

/** The `message_start` event streamToAnthropic normally yields first, extracted so gateway.ts
 *  can send it the moment it opens the client's SSE connection — before queueing for an engine
 *  slot — instead of only once the engine has actually accepted the request. Real Anthropic
 *  behavior: message_start marks the request being ACCEPTED, not generation starting; waiting
 *  for engine bytes to send it would reintroduce exactly the silent gap ADR-347 exists to close.
 *  Paired with streamToAnthropic's `skipMessageStart` so it's never sent twice. */
export function messageStartEvent(msgId: string, modelName: string): SseEvent {
  return sse('message_start', {
    message: {
      id: msgId,
      type: 'message',
      role: 'assistant',
      content: [],
      model: modelName,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 1 },
    },
  })
}

export interface StreamToAnthropicOptions {
  onUsage?: (u: StreamUsage) => void
  onLive?: (p: LiveProgress) => void
  onToolCalls?: (calls: StreamToolCall[]) => void
  pingIntervalMs?: number
  /** Set when the caller already sent messageStartEvent() itself (gateway.ts, ADR-347) before
   *  this generator was even constructed — e.g. right when the client's SSE connection opens,
   *  ahead of queueing for an engine slot. Emitting it again here would send message_start twice. */
  skipMessageStart?: boolean
  /** Applied to an in-stream engine error's text before it reaches the client — gateway.ts hands
   *  in redactLocalPaths, as it does for describeEngineError. */
  redact?: (text: string) => string
}

export async function* streamToAnthropic(
  oaiStream: ReadableStream<Uint8Array>,
  modelName: string,
  msgId: string,
  opts: StreamToAnthropicOptions = {},
): AsyncGenerator<SseEvent> {
  const { onUsage, onLive, onToolCalls, pingIntervalMs = DEFAULT_PING_INTERVAL_MS, skipMessageStart = false, redact = (t: string) => t } = opts
  let blockIdx = 0
  let inThinking = false
  let inText = false
  let activeToolIdx = -1
  // Keyed by the engine's own `tool_calls[].index`, which is what groups a call's deltas
  // together — NOT by blockIdx (that also advances for thinking/text blocks) and not by id
  // (absent on every delta after the first).
  const toolAcc = new Map<number, { id: string; name: string; args: string }>()
  let stopReason = 'end_turn'
  let outputTokens = 0
  let inputTokens = 0
  let cacheReadTokens = 0
  let promptTps = 0
  let genTps = 0
  let liveOut = 0 // running generated-token count for the live engine-card row

  if (!skipMessageStart) yield messageStartEvent(msgId, modelName)

  const reader = oaiStream.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let failed = false
  // The engine's final chunk (one with a finish_reason) or its `[DONE]` arrived: the reply is complete.
  let finished = false
  // Fixed cadence from stream start, NOT reset on every `reader.read()` resolution — see the
  // ADR-342 postmortem below for why that distinction is load-bearing.
  let nextPingAt = Date.now() + pingIntervalMs

  try {
    outer: while (true) {
      const readPromise = reader.read()
      // Attach a handler at creation time, unconditionally — the `remaining === 0` shortcut
      // below can `yield` a ping without ever calling `waitOrPing` (the only place that used to
      // attach one), leaving `readPromise` unhandled while the generator is suspended at that
      // `yield`. If the upstream errors during that window, Node reports an unhandledRejection
      // for a path this function already handles correctly one line down. This `.catch` only
      // marks the promise handled for that purpose; `await readPromise` below still throws
      // normally into the surrounding try/catch.
      readPromise.catch(() => {})
      // Race against the REMAINING time on the fixed schedule, not a fresh full interval each
      // time — a naive "race against pingIntervalMs on every read" (the first version of this
      // fix) looked correct in isolation and passed against a mocked stream, but measured FALSE
      // against the real engine: llama-server streams a `prompt_progress` chunk roughly every
      // few hundred ms throughout the whole prefill (return_progress: true, above) — each one
      // resolves `reader.read()` almost instantly, restarting the race before the ping timer
      // could ever fire, even though NONE of those chunks are forwarded to the client (they're
      // swallowed below, `onLive` only) — so the CLIENT still saw total silence for the entire
      // prefill. Live-verified: a 25s real prefill against a loaded 35B model produced zero
      // pings under the per-read-reset version. This fixed-schedule version fires on schedule
      // regardless of how many progress-only reads resolve in between.
      let result: Awaited<ReturnType<typeof reader.read>>
      while (true) {
        const remaining = Math.max(0, nextPingAt - Date.now())
        const outcome = remaining === 0 ? 'ping' : await waitOrPing(readPromise, remaining)
        if (outcome === 'ping') {
          yield sse('ping', {})
          nextPingAt = Date.now() + pingIntervalMs
          continue
        }
        result = await readPromise
        break
      }
      const { done, value } = result
      if (done) {
        // The body ended with neither a finish_reason nor `[DONE]`: the engine went away mid-reply. A chunked body
        // cut off by a closed socket rejects the read (the catch below), but a body delimited by the connection's
        // close (Python's http.server, which mlx-lm's server is built on, sends one) just ends, and so does a chunked
        // body the engine closed early. It used to end as a clean end_turn, a truncated answer the client took as
        // complete, as an in-stream error did before (below).
        if (!finished) {
          failed = true
          yield sse('error', { error: { type: 'api_error', message: 'The engine closed the stream before the reply was complete.' } })
        }
        break
      }
      buf += dec.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const raw = line.slice(6).trim()
        if (raw === '[DONE]') {
          finished = true
          break outer
        }

        let chunk: Record<string, unknown>
        try {
          chunk = JSON.parse(raw) as Record<string, unknown>
        } catch {
          continue
        }

        // An error the engine hit AFTER streaming began, sent in-stream before it closes:
        // llama-server's `data: {"error":{...}}`, LiteRT-LM's `event: response.error` with
        // `data: {"error":"…"}`. It has no `choices`, so it used to be skipped and the stream
        // ended as a clean end_turn — a truncated answer the client took as complete.
        if (chunk.error) {
          failed = true
          const e = chunk.error as { message?: unknown } | string
          const message = typeof e === 'string' ? e : typeof e.message === 'string' ? e.message : 'Engine error.'
          yield sse('error', { error: { type: 'api_error', message: redact(message) } })
          break outer
        }

        // Prompt-processing progress (return_progress): drives the live prefill % on
        // the engine card. Consumed here — never forwarded to the Anthropic client.
        const pp = chunk.prompt_progress as { processed?: number; total?: number } | undefined
        if (pp?.total) {
          onLive?.({ phase: 'prompt', pct: Math.round(((pp.processed ?? 0) / pp.total) * 100), outputTokens: 0 })
          continue
        }

        const usage = chunk.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined
        if (usage?.completion_tokens) outputTokens = usage.completion_tokens
        if (usage?.prompt_tokens) inputTokens = usage.prompt_tokens
        // Cache-reused prompt tokens: current llama.cpp reports `cache_n`; older builds used
        // `prompt_n_reuse`. Accept either so cache_read_input_tokens isn't silently stuck at 0.
        const timings = chunk.timings as {
          cache_n?: number; prompt_n_reuse?: number; prompt_per_second?: number; predicted_per_second?: number
        } | undefined
        const cacheN = timings?.cache_n ?? timings?.prompt_n_reuse
        if (cacheN != null) cacheReadTokens = cacheN
        // Same object already being read for cache_n — the real per-phase rates were sitting right
        // here unread, which is why a terminal-agent session's stats row had to derive them from
        // wall-clock and got decode ~6x too low (ADR-300).
        if (timings?.prompt_per_second) promptTps = timings.prompt_per_second
        if (timings?.predicted_per_second) genTps = timings.predicted_per_second

        const choices = chunk.choices as Array<{ delta?: OAIDelta; finish_reason?: string | null }> | undefined
        if (!choices?.length) continue
        const choice = choices[0]
        if (choice.finish_reason) {
          stopReason = FINISH[choice.finish_reason] ?? 'end_turn'
          finished = true
        }
        const delta: OAIDelta = choice.delta ?? {}

        // At most one block is open at a time: whichever one is open is closed before another kind
        // starts. Text after a tool call (between parallel calls, or trailing) and reasoning after
        // text both happen; reusing the open block's index there made Claude Code's accumulator
        // overwrite the tool_use and then throw "Content block not found" on the stray stop.
        // reasoning_content → thinking block
        if (delta.reasoning_content) {
          if (!inThinking) {
            if (inText) {
              yield cbStop(blockIdx)
              inText = false
              blockIdx++
            }
            if (activeToolIdx >= 0) {
              yield cbStop(blockIdx)
              activeToolIdx = -1
              blockIdx++
            }
            inThinking = true
            yield cbStart(blockIdx, { type: 'thinking', thinking: '' })
          }
          yield cbDelta(blockIdx, { type: 'thinking_delta', thinking: delta.reasoning_content })
          onLive?.({ phase: 'gen', pct: 0, outputTokens: ++liveOut })
        }

        // content → text block
        if (delta.content) {
          if (inThinking) {
            yield cbStop(blockIdx)
            inThinking = false
            blockIdx++
          }
          if (activeToolIdx >= 0) {
            yield cbStop(blockIdx)
            activeToolIdx = -1
            blockIdx++
          }
          if (!inText) {
            inText = true
            yield cbStart(blockIdx, { type: 'text', text: '' })
          }
          yield cbDelta(blockIdx, { type: 'text_delta', text: delta.content })
          onLive?.({ phase: 'gen', pct: 0, outputTokens: ++liveOut })
        }

        // tool_calls → tool_use blocks
        if (delta.tool_calls?.length) {
          if (inThinking) {
            yield cbStop(blockIdx)
            inThinking = false
            blockIdx++
          }
          if (inText) {
            yield cbStop(blockIdx)
            inText = false
            blockIdx++
          }
          for (const tc of delta.tool_calls) {
            // Side-channel accumulation, kept strictly ahead of (and independent of) the block
            // bookkeeping below so it can never perturb a single byte of the client's SSE output.
            // `id`/`name` are only filled in when still empty: they arrive on the FIRST delta of
            // a run and would be clobbered back to '' by the `?? ''` fallbacks on later ones.
            let acc = toolAcc.get(tc.index)
            if (!acc) {
              acc = { id: '', name: '', args: '' }
              toolAcc.set(tc.index, acc)
            }
            if (!acc.id && tc.id) acc.id = tc.id
            if (!acc.name && tc.function?.name) acc.name = tc.function.name
            if (tc.function?.arguments) acc.args += tc.function.arguments

            if (tc.index !== activeToolIdx) {
              if (activeToolIdx >= 0) {
                yield cbStop(blockIdx)
                blockIdx++
              }
              activeToolIdx = tc.index
              yield cbStart(blockIdx, {
                type: 'tool_use',
                id: tc.id ?? '',
                name: tc.function?.name ?? '',
                input: {},
              })
            }
            if (tc.function?.arguments) {
              yield cbDelta(blockIdx, { type: 'input_json_delta', partial_json: tc.function.arguments })
            }
          }
        }
      }
    }
  } catch {
    failed = true
    yield sse('error', { error: { type: 'api_error', message: 'engine stopped' } })
  } finally {
    // cancel() (not releaseLock()) propagates teardown to the upstream engine body, so
    // a client that disconnects mid-stream actually stops the engine generating rather
    // than leaving the request occupying a slot. Safe to call after normal completion.
    await reader.cancel().catch(() => {})
  }

  if (!failed) {
    if (inThinking) {
      yield cbStop(blockIdx)
      blockIdx++
    }
    if (inText) {
      yield cbStop(blockIdx)
      blockIdx++
    }
    if (activeToolIdx >= 0) {
      yield cbStop(blockIdx)
      blockIdx++
    }
    // Anthropic usage fields are DISJOINT: the full prompt = input_tokens +
    // cache_read_input_tokens + cache_creation_input_tokens, and clients (incl.
    // Claude Code's context meter) sum them to size the context. llama.cpp's
    // `prompt_tokens` is the WHOLE prompt (cached + uncached), so report only the
    // non-cached remainder here — otherwise the cached prefix is counted twice and
    // the meter balloons (e.g. an agentic 100k prompt that's ~95k cached would read
    // as ~195k). Clamp at 0 in case cache_n ever exceeds prompt_tokens.
    const nonCachedInput = Math.max(0, inputTokens - cacheReadTokens)
    yield sse('message_delta', {
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { input_tokens: nonCachedInput, output_tokens: outputTokens, cache_read_input_tokens: cacheReadTokens },
    })
    yield sse('message_stop', {})
    // Best-effort session stats (B4): hand off the final usage. Never throws.
    if (onUsage) {
      try {
        onUsage({
          inputTokens,
          outputTokens,
          promptTps: promptTps > 0 ? promptTps : undefined,
          genTps: genTps > 0 ? genTps : undefined,
        })
      } catch { /* swallow */ }
    }
    // Best-effort observation of the turn's tool calls, finalised only here: an argument buffer
    // is only valid JSON once its LAST fragment has arrived, so nothing can be parsed mid-loop.
    // Fires on every completed stream, including one with no tool calls at all (an empty array)
    // — the observer's job is "a real turn happened", of which the calls are only one part; a
    // text-only reply must still reach it. A call whose buffer doesn't parse is dropped rather
    // than thrown on: the client has already received that call verbatim as input_json_delta
    // chunks and its own turn is unaffected by what an observer could or couldn't make of it.
    if (onToolCalls) {
      const calls: StreamToolCall[] = []
      for (const acc of toolAcc.values()) {
        try {
          calls.push({ id: acc.id, name: acc.name, input: JSON.parse(acc.args) })
        } catch { /* unparseable fragment run — skip this one call, keep the rest */ }
      }
      try { onToolCalls(calls) } catch { /* swallow */ }
    }
  }
}

// ─── SSE helpers ──────────────────────────────────────────────────────────

function sse(event: string, data: Record<string, unknown>): SseEvent {
  return { event, data: JSON.stringify({ type: event, ...data }) }
}

function cbStart(index: number, content_block: unknown): SseEvent {
  return {
    event: 'content_block_start',
    data: JSON.stringify({ type: 'content_block_start', index, content_block }),
  }
}

function cbDelta(index: number, delta: unknown): SseEvent {
  return {
    event: 'content_block_delta',
    data: JSON.stringify({ type: 'content_block_delta', index, delta }),
  }
}

function cbStop(index: number): SseEvent {
  return {
    event: 'content_block_stop',
    data: JSON.stringify({ type: 'content_block_stop', index }),
  }
}
