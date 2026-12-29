// Gateway translation tests: the max-tokens clamp, and the live-progress wiring on
// the Anthropic stream translator (prefill % + token count published to the engine
// card, with prompt_progress chunks consumed rather than forwarded to the client).
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { clampMaxTokens } from '../config/config'
import { mapToOpenAI, streamToAnthropic, waitOrPing, pingWhilePending, messageStartEvent, type LiveProgress } from './anthropic'

// ── clampMaxTokens ──────────────────────────────────────────────────────────

test('clampMaxTokens: limit 0 (unlimited) leaves the request untouched', () => {
  assert.equal(clampMaxTokens(5000, 0), 5000)
  assert.equal(clampMaxTokens(undefined, 0), undefined)
})

test('clampMaxTokens: caps a larger request down to the limit', () => {
  assert.equal(clampMaxTokens(32000, 4096), 4096)
})

test('clampMaxTokens: keeps a smaller request as-is', () => {
  assert.equal(clampMaxTokens(1000, 4096), 1000)
})

test('clampMaxTokens: no request value falls back to the limit', () => {
  assert.equal(clampMaxTokens(undefined, 4096), 4096)
  assert.equal(clampMaxTokens(0, 4096), 4096)
})

// ── mapToOpenAI injects return_progress when streaming ──────────────────────

test('mapToOpenAI sets return_progress only for streaming requests', () => {
  const streamed = mapToOpenAI({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 10, stream: true })
  assert.equal(streamed.return_progress, true)
  const nonStreamed = mapToOpenAI({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 })
  assert.equal(nonStreamed.return_progress, undefined)
})

test('mapToOpenAI: tool_choice none is OpenAI\'s none, not a forced call of a function with no name', () => {
  const tools = [{ name: 'read', input_schema: { type: 'object' } }]
  const ask = (tool_choice: Record<string, unknown>) =>
    mapToOpenAI({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 10, tools, tool_choice } as never).tool_choice
  assert.equal(ask({ type: 'none' }), 'none')
  assert.equal(ask({ type: 'auto' }), 'auto')
  assert.equal(ask({ type: 'any' }), 'required')
  assert.deepEqual(ask({ type: 'tool', name: 'read' }), { type: 'function', function: { name: 'read' } })
})

// ── A user turn's blocks: mapped, refused naming the block, or noted, never left out ──────────────────────────────
// The mapping dropped every user block it did not know, and a turn holding only those vanished: [user, assistant,
// user(a PDF document)] reached the engine as [user, assistant], so the model answered the turn before it (and
// LiteRT-LM refused it as continuing a reply). The turn the reply answers is refused when it holds nothing else; beside
// anything sendable, or in an earlier turn, the block goes as a note, since every later request carries it again.

const PDF = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } }
const earlier = [
  { role: 'user', content: 'Summarize the attached file.' },
  { role: 'assistant', content: [{ type: 'text', text: 'Please attach it.' }] },
]
const lastTurn = (content: unknown) =>
  (mapToOpenAI({ max_tokens: 64, messages: [...earlier, { role: 'user', content }] } as never).messages as Array<{ role: string; content: unknown }>).at(-1)

test('mapToOpenAI: a document with a text or content source reaches the engine as the user turn\'s text', () => {
  assert.deepEqual(lastTurn([{ type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'Q3 revenue rose 4%.' }, title: 'report.txt' }]),
    { role: 'user', content: 'report.txt\n\nQ3 revenue rose 4%.' })
  assert.deepEqual(lastTurn([{ type: 'document', source: { type: 'content', content: 'plain text' } }]), { role: 'user', content: 'plain text' })
  assert.deepEqual(lastTurn([
    { type: 'text', text: 'Compare these.' },
    { type: 'document', source: { type: 'content', content: [{ type: 'text', text: 'page 1' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA=' } }] } },
  ]), { role: 'user', content: [
    { type: 'text', text: 'Compare these.' },
    { type: 'text', text: 'page 1' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA=' } },
  ] })
})

// An image by URL used to go out as `data:undefined;base64,undefined`. Handing the URL on for llama-server to download
// would let any gateway caller (a remote key, a Turbo Link peer) make this machine fetch an address of its choosing
// (169.254.169.254, the LAN) outside fetch_url's SSRF policy, so it is refused like a file source: send it base64.
test('mapToOpenAI: an image by URL is refused, never passed to the engine to fetch', () => {
  for (const url of ['https://example.com/cat.png', 'http://169.254.169.254/latest/meta-data/', 'http://192.168.1.1/admin.png']) {
    assert.throws(
      () => mapToOpenAI({ max_tokens: 64, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url } }] }] } as never),
      /^Error: messages\.0\.content\.0: an `image` block with a url source cannot be sent to a local model: send it base64/,
    )
  }
  // Beside text the turn still goes, the image as a note, so the engine is given no URL.
  const sent = mapToOpenAI({ max_tokens: 64, messages: [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image', source: { type: 'url', url: 'http://10.0.0.1/x.png' } }] }] } as never)
  assert.ok(!JSON.stringify(sent).includes('10.0.0.1'), 'the URL never reaches the engine request')
})

test('mapToOpenAI: a null or non-object content block is refused as a block, not a TypeError', () => {
  for (const bad of [null, 7, 'text']) {
    assert.throws(
      () => mapToOpenAI({ max_tokens: 64, messages: [{ role: 'user', content: [bad] }] } as never),
      /^Error: messages\.0\.content\.0: a content block must be an object/,
    )
  }
})

test('mapToOpenAI: the turn the reply answers is refused when it holds only blocks it cannot send, naming the first, and an empty turn as Anthropic\'s API refuses it', () => {
  const refusal = (content: unknown) => {
    try {
      mapToOpenAI({ max_tokens: 64, messages: [...earlier, { role: 'user', content }] } as never)
    } catch (e) {
      return (e as Error).message
    }
    return 'mapped'
  }
  assert.match(refusal([PDF]), /^messages\.2\.content\.0: a `document` block with a base64 source cannot be sent to a local model/)
  assert.match(refusal([PDF, { type: 'search_result', source: 'https://example.com', title: 't', content: [] }]), /^messages\.2\.content\.0: a `document` block/, 'the first')
  assert.match(refusal([{ type: 'document', source: { type: 'content', content: [] } }, PDF]), /^messages\.2\.content\.1: /, 'a document of no content sends nothing either')
  assert.match(refusal([{ type: 'document', source: { type: 'url', url: 'https://example.com/a.pdf' } }]), /a `document` block with a url source/)
  assert.match(refusal([{ type: 'document', source: { type: 'file', file_id: 'file_1' } }]), /a `document` block with a file source/)
  assert.match(refusal([{ type: 'search_result', source: 'https://example.com', title: 't', content: [] }]), /a `search_result` content block cannot be sent/)
  assert.match(refusal([{ type: 'image', source: { type: 'file', file_id: 'file_2' } }]), /an `image` block with a file source/)
  assert.equal(refusal([]), 'messages.2: all messages must have non-empty content except for the optional final assistant message')
  // A turn of tool results alone is no empty turn: they go out as tool messages, as before.
  assert.equal(refusal([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]), 'mapped')
  // Followed by an assistant prefill, the last user turn is still the one the reply answers.
  assert.throws(() => mapToOpenAI({ max_tokens: 64, messages: [{ role: 'user', content: [PDF] }, { role: 'assistant', content: 'The PDF says' }] } as never),
    /^Error: messages\.0\.content\.0: a `document` block with a base64 source/)
  // An empty turn is refused wherever it is, as the API refuses it.
  assert.throws(() => mapToOpenAI({ max_tokens: 64, messages: [{ role: 'user', content: [] }, ...earlier.slice(1), { role: 'user', content: 'hi' }] } as never),
    /^Error: messages\.0: all messages must have non-empty content/)
})

// An agent CLI's Read of a PDF returns the PDF as a document beside the Read's tool_result (merged into one user turn),
// or inside the tool_result. Refused, that turn stayed the last: the client keeps no assistant turn for an API error
// and adds the next prompt to the turn, so every later prompt got the same 400. Beside anything sendable the block goes
// as its note, in the turn the reply answers too.
test('mapToOpenAI: beside a tool_result, text or anything sendable, the answered turn\'s unsendable block goes as its note', () => {
  const NOTE = '[a PDF document was attached here; this local model cannot read it]'
  const read = [
    { role: 'user', content: 'Summarize docs/spec.pdf.' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'docs/spec.pdf' } }] },
  ]
  const mapped = (content: unknown) =>
    (mapToOpenAI({ max_tokens: 64, messages: [...read, { role: 'user', content }] } as never).messages as Array<Record<string, unknown>>).slice(2)
  const result = { type: 'tool_result', tool_use_id: 'r1', content: 'PDF file read: docs/spec.pdf (1 KB)' }
  assert.deepEqual(mapped([result, PDF]), [
    { role: 'tool', tool_call_id: 'r1', content: 'PDF file read: docs/spec.pdf (1 KB)' },
    { role: 'user', content: NOTE },
  ])
  // The next prompt, added to that turn, is answered too.
  assert.deepEqual(mapped([result, PDF, { type: 'text', text: 'Answer from the file name only.' }]), [
    { role: 'tool', tool_call_id: 'r1', content: 'PDF file read: docs/spec.pdf (1 KB)' },
    { role: 'user', content: [{ type: 'text', text: NOTE }, { type: 'text', text: 'Answer from the file name only.' }] },
  ])
  assert.deepEqual(mapped([{ type: 'text', text: 'see the file' }, PDF]),
    [{ role: 'user', content: [{ type: 'text', text: 'see the file' }, { type: 'text', text: NOTE }] }], 'beside text, in its place')
  // Inside the tool_result: the PDF as its note, a text document as its text, an image left out as before.
  assert.deepEqual(mapped([{ type: 'tool_result', tool_use_id: 'r1', content: [{ type: 'text', text: 'PDF file read: docs/spec.pdf (1 KB)' }, PDF] }]),
    [{ role: 'tool', tool_call_id: 'r1', content: `PDF file read: docs/spec.pdf (1 KB)\n${NOTE}` }])
  assert.deepEqual(mapped([{ type: 'tool_result', tool_use_id: 'r1', content: [
    { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'page one' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA=' } },
  ] }]), [{ role: 'tool', tool_call_id: 'r1', content: 'page one' }])
})

test('mapToOpenAI: an earlier turn\'s block it cannot send goes as a note saying what was there, so the conversation goes on', () => {
  const later = [{ role: 'assistant', content: 'I cannot open that file.' }, { role: 'user', content: 'Then answer from my question.' }]
  const mapped = (content: unknown) =>
    (mapToOpenAI({ max_tokens: 64, messages: [earlier[0], earlier[1], { role: 'user', content }, ...later] } as never).messages as Array<{ role: string; content: unknown }>)
  const NOTE = '[a PDF document was attached here; this local model cannot read it]'
  assert.deepEqual(mapped([PDF]), [
    { role: 'user', content: 'Summarize the attached file.' },
    { role: 'assistant', content: 'Please attach it.' },
    { role: 'user', content: NOTE },
    { role: 'assistant', content: 'I cannot open that file.' },
    { role: 'user', content: 'Then answer from my question.' },
  ])
  assert.deepEqual(mapped([{ type: 'text', text: 'Here it is.' }, PDF]).at(2),
    { role: 'user', content: [{ type: 'text', text: 'Here it is.' }, { type: 'text', text: NOTE }] }, 'beside text, in its place')
  assert.deepEqual(mapped([{ type: 'document', source: { type: 'url', url: 'https://example.com/a.pdf' } }]).at(2),
    { role: 'user', content: '[a document was attached here; this local model cannot read it]' })
  assert.deepEqual(mapped([{ type: 'image', source: { type: 'file', file_id: 'file_2' } }]).at(2),
    { role: 'user', content: '[an image was attached here; this local model cannot read it]' })
  assert.deepEqual(mapped([{ type: 'search_result', source: 'https://example.com', title: 't', content: [] }]).at(2),
    { role: 'user', content: '[a search_result block was here; this local model cannot read it]' })
})

// ── mapToOpenAI forwards the extended-thinking budget ───────────────────────
// Regression coverage for a real bug (found + fully root-caused live 2026-07-23):
// mapToOpenAI never forwarded any thinking budget to thinking_budget_tokens (the
// field the engine's sampler actually reads — see chat-routes.ts's runGeneration for
// the same mechanism on the in-app chat path). With no budget forwarded, the local
// model reasoned unconstrained and could exhaust the entire max_tokens response on
// "thinking," leaving zero tokens for the actual answer — the request succeeds (200,
// valid stream) but the user sees no response at all.
//
// Captured from a REAL Claude Code request via temporary daemon-side logging:
// {"max_tokens":32000,"thinking":{"type":"adaptive","display":"omitted"},"stream":true}
// — note there is no `budget_tokens` at all, and `type` is `"adaptive"`, not the
// `"enabled"` this code originally (and wrongly) assumed was the only real shape.
// An adaptive/budget-less thinking request gets a conservative default (half of
// max_tokens) rather than being left unbounded — confirmed to fix the live repro
// (the exact request above, replayed against the real daemon, produced visible text
// after this fix; it produced nothing, twice in a row, before it).

test('mapToOpenAI forwards an explicit thinking.budget_tokens exactly, unchanged, when it fits within half of max_tokens', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 32000,
    thinking: { type: 'enabled', budget_tokens: 4096 },
  })
  assert.equal(oai.thinking_budget_tokens, 4096)
})

// Regression coverage for a real gap flagged by pre-release review (2026-07-23): a server-side
// maxTokens cap clamps req.max_tokens in gateway.ts BEFORE mapToOpenAI runs, but a client's
// explicit budget_tokens doesn't know about that cap. An explicit budget >= the (possibly
// clamped) max_tokens could reintroduce the exact "no response" bug this file's other tests
// guard against, just via the explicit-budget path instead of the no-budget default path.
test('mapToOpenAI clamps an explicit thinking.budget_tokens that exceeds half of max_tokens', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 4096,
    thinking: { type: 'enabled', budget_tokens: 24000 },
  })
  assert.equal(oai.thinking_budget_tokens, 2048)
})

test('mapToOpenAI forwards an explicit thinking.budget_tokens unclamped when max_tokens is absent', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    thinking: { type: 'enabled', budget_tokens: 24000 },
  })
  assert.equal(oai.thinking_budget_tokens, 24000)
})

test('mapToOpenAI leaves thinking_budget_tokens unset when the caller sends no thinking field at all', () => {
  const oai = mapToOpenAI({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 1024 })
  assert.equal('thinking_budget_tokens' in oai, false)
})

test('mapToOpenAI defaults to half of max_tokens for adaptive thinking with no budget_tokens (the real Claude Code shape)', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 32000,
    thinking: { type: 'adaptive', display: 'omitted' },
  })
  assert.equal(oai.thinking_budget_tokens, 16000)
})

test('mapToOpenAI defaults to half of max_tokens when thinking is enabled but budget_tokens is missing, zero, or negative', () => {
  const missing = mapToOpenAI({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 1024, thinking: { type: 'enabled' } })
  assert.equal(missing.thinking_budget_tokens, 512)

  const zero = mapToOpenAI({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 1024, thinking: { type: 'enabled', budget_tokens: 0 } })
  assert.equal(zero.thinking_budget_tokens, 512)

  const negative = mapToOpenAI({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 1024, thinking: { type: 'enabled', budget_tokens: -5 } })
  assert.equal(negative.thinking_budget_tokens, 512)
})

test('mapToOpenAI leaves thinking_budget_tokens unset when thinking is enabled but max_tokens is absent (nothing sane to default off of)', () => {
  const oai = mapToOpenAI({ messages: [{ role: 'user', content: 'hi' }], thinking: { type: 'enabled' } })
  assert.equal('thinking_budget_tokens' in oai, false)
})

// thinking:{type:'disabled'} is the Anthropic API's explicit off switch. It used to fall into the
// budget-less default above (half of max_tokens, no enable_thinking:false), so a model that thinks
// by default kept reasoning on 4000 of 8000 tokens after the client had turned thinking off.
test("mapToOpenAI maps thinking {type:'disabled'} to off: budget 0 plus enable_thinking false", () => {
  const oai = mapToOpenAI({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 8000, thinking: { type: 'disabled' } })
  assert.equal(oai.thinking_budget_tokens, 0)
  assert.deepEqual(oai.chat_template_kwargs, { enable_thinking: false })
})

// ── mapToOpenAI maps a `role:'system'` entry inside `messages` correctly ────
// Regression coverage for a real bug (found + fully root-caused live 2026-07-23, via a
// captured real Claude Code request): Claude Code injects hook context (e.g. a
// SessionStart-hook block) as a `role:'system'` message directly inside `messages` —
// not just via the top-level `system` field. The per-message loop below only branched
// on `msg.role === 'user'`; anything else (including this system entry) fell into the
// assistant branch and got hardcoded to `role: 'assistant'`. That made the model see a
// conversation where the ASSISTANT had apparently already spoken (the hook-context
// text), so it treated its turn as already finished and emitted an immediate
// end-of-turn with zero content blocks — a real "no response" bug, not a timeout or
// crash. Replaying the exact captured request (2 messages: a user turn, then this
// system-role turn) against the fixed code produced a real thinking block + real text;
// against the pre-fix code it produced output_tokens:1 and no content blocks at all.
test('mapToOpenAI maps a mid-conversation role:"system" message to an OpenAI system message, not assistant', () => {
  const oai = mapToOpenAI({
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'system', content: [{ type: 'text', text: 'SessionStart hook additional context: ...' }] },
    ],
    max_tokens: 100,
  })
  const msgs = oai.messages as Array<{ role: string; content?: unknown }>
  const injected = msgs.find((m) => m.content === 'SessionStart hook additional context: ...')
  assert.ok(injected, 'the system-role message must appear in the mapped messages')
  assert.equal(injected!.role, 'system')
  assert.ok(
    !msgs.some((m) => m.role === 'assistant' && m.content === 'SessionStart hook additional context: ...'),
    'must NOT be relabeled as an assistant message',
  )
})

// ── mapToOpenAI folds every system-role text into ONE leading message ──────
// Regression for a real bug hit live (2026-07-29): a mid-conversation role:'system' message
// (fixed above to map correctly, not as 'assistant') was still emitted at its ORIGINAL position
// in `messages` — after the top-level `system` field's own message and after any user/assistant
// turns before it. That produced an array like [system, user, assistant, system, ...], which a
// strict jinja chat template (Qwen3.6/Ornith) rejects outright with a real 400: `Jinja Exception:
// System message must be at the beginning`. Every system-role text (the top-level `system` field
// AND any mid-conversation role:'system' entries) must fold into exactly one message at index 0.
test('mapToOpenAI folds a top-level system field + a mid-conversation system message into ONE leading system message', () => {
  const oai = mapToOpenAI({
    system: 'You are Claude Code.',
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'system', content: [{ type: 'text', text: 'SessionStart hook additional context: ...' }] },
      { role: 'user', content: 'do the thing' },
    ],
    max_tokens: 100,
  })
  const msgs = oai.messages as Array<{ role: string; content?: unknown }>
  assert.equal(msgs.filter((m) => m.role === 'system').length, 1, 'exactly one system message must survive')
  assert.equal(msgs[0].role, 'system', 'the system message must be first — the whole point of the fix')
  assert.equal(msgs[0].content, 'You are Claude Code.\n\nSessionStart hook additional context: ...')
  assert.deepEqual(
    msgs.slice(1).map((m) => m.role),
    ['user', 'assistant', 'user'],
    'every other message keeps its original order and role, with the system entry removed from its old position',
  )
})

test('mapToOpenAI: a mid-conversation system message with no top-level system field still ends up first', () => {
  const oai = mapToOpenAI({
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'system', content: [{ type: 'text', text: 'hook context' }] },
    ],
    max_tokens: 100,
  })
  const msgs = oai.messages as Array<{ role: string; content?: unknown }>
  assert.equal(msgs[0].role, 'system')
  assert.equal(msgs[0].content, 'hook context')
  assert.equal(msgs[1].role, 'user')
})

// ── mapToOpenAI strips JSON-Schema `format` from tool parameters ────────────
// Regression for a real bug hit live (2026-07-29): a Notion MCP tool's deeply-nested rich_text
// schema had a `date.start` field with `format: 'date'`. llama.cpp's JSON-schema-to-grammar
// converter has a bug for that format — it emits regex-style `\d` escapes GBNF doesn't support,
// which fails to parse and breaks tool-calling for the WHOLE request (a real 400: "Failed to
// initialize samplers: failed to parse grammar"), not just that one field. `format` must be
// stripped recursively — through nested `properties`, `items`, and `anyOf` — before forwarding
// any tool schema to the engine.
test('mapToOpenAI strips a top-level `format` keyword from a tool parameter schema', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 100,
    tools: [
      {
        name: 'set_date',
        input_schema: { type: 'object', properties: { day: { type: 'string', format: 'date' } } },
      },
    ],
  })
  const tools = oai.tools as Array<{ function: { parameters: Record<string, unknown> } }>
  const day = (tools[0].function.parameters.properties as Record<string, unknown>).day as Record<string, unknown>
  assert.equal('format' in day, false, 'format must be stripped, not just ignored')
  assert.equal(day.type, 'string', 'the rest of the schema must survive untouched')
})

test('mapToOpenAI strips `format` recursively through nested properties, arrays, and anyOf', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 100,
    tools: [
      {
        name: 'notion_create_comment',
        input_schema: {
          type: 'object',
          properties: {
            rich_text: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  mention: {
                    anyOf: [
                      { type: 'object', properties: { date: { type: 'object', properties: { start: { type: 'string', format: 'date' } } } } },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    ],
  })
  // Walk the exact same nested path a real Notion tool schema has and confirm no `format`
  // key survives anywhere in the tree — a JSON.stringify round-trip is the simplest whole-tree check.
  const tools = oai.tools as Array<{ function: { parameters: unknown } }>
  assert.equal(JSON.stringify(tools[0].function.parameters).includes('"format"'), false)
})

// ── mapToOpenAI ALSO strips `pattern` — the same failure class, a different keyword ────────
// `pattern` is an arbitrary caller-supplied regex, compiled into GBNF the same way `format` is —
// a strictly BIGGER risk than format's fixed conversions, since any construct a third-party
// tool's regex happens to use can fail the same way, via a different tool/field each time.
test('mapToOpenAI strips a `pattern` keyword from a tool parameter schema, nested or not', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 100,
    tools: [
      {
        name: 'set_phone',
        input_schema: {
          type: 'object',
          properties: {
            phone: { type: 'string', pattern: '^\\+?[0-9]{7,15}$' },
            contact: { type: 'object', properties: { id: { type: 'string', pattern: '^[A-Z0-9]{8}$' } } },
          },
        },
      },
    ],
  })
  const tools = oai.tools as Array<{ function: { parameters: unknown } }>
  const serialized = JSON.stringify(tools[0].function.parameters)
  assert.equal(serialized.includes('"pattern"'), false, 'pattern must be stripped, nested or not')
  assert.ok(serialized.includes('"phone"'), 'the rest of the schema must survive untouched')
})

// ── mapToOpenAI strips the numeric/length/count BOUND keywords too ──────────────────────────
// A second, distinct grammar failure mode, root-caused from the engine's own dump of the failing
// grammar: llama.cpp compiles bound keywords into GBNF `{m,n}` repetition operators and giant
// digit-range rules, then refuses the grammar when rule-complexity × repetition trips its guard
// ("number of rules that are going to be repeated multiplied by the new repetition exceeds sane
// defaults"). The real failing request carried all three shapes asserted below.
test('mapToOpenAI strips bound keywords that llama.cpp compiles into {m,n} repetitions', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 100,
    tools: [
      {
        name: 'sync_assets',
        input_schema: {
          type: 'object',
          properties: {
            // `maxItems: 255` → `(item){0,255}` in GBNF
            assets: {
              type: 'array',
              maxItems: 255,
              minItems: 1,
              // `maxLength` → `char{1,255}`
              items: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 255 } } },
            },
            // `maximum: Number.MAX_SAFE_INTEGER` → ONE rule thousands of elements long
            offset: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
            ratio: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, multipleOf: 0.01 },
          },
        },
      },
    ],
  })
  const params = (oai.tools as Array<{ function: { parameters: unknown } }>)[0].function.parameters
  const serialized = JSON.stringify(params)

  for (const keyword of ['minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']) {
    assert.equal(serialized.includes(`"${keyword}"`), false, `${keyword} must be stripped, at any depth`)
  }
  // Structure — the part constrained decoding actually needs — must survive intact.
  assert.ok(serialized.includes('"assets"') && serialized.includes('"offset"') && serialized.includes('"ratio"'))
  assert.ok(serialized.includes('"array"') && serialized.includes('"integer"'), 'types must survive')
  assert.ok(serialized.includes('"items"') && serialized.includes('"name"'), 'nested shape must survive')
})

// Pre-release review catch (PR #86): the strip matched by key at EVERY depth, so a tool parameter
// whose NAME collides with a schema keyword was deleted along with the keyword. Claude Code's own
// Grep tool takes a required parameter literally named `pattern`, so this fired constantly and
// silently — the engine was handed a tool with no `pattern` argument that still required one.
test('mapToOpenAI keeps tool PARAMETERS whose name collides with a schema keyword (pattern/format/maximum)', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 100,
    tools: [{
      name: 'Grep',
      input_schema: {
        type: 'object',
        properties: {
          // Every one of these is a legitimate parameter NAME that is also a schema keyword.
          pattern: { type: 'string', description: 'regex', maxLength: 2000 },
          format: { type: 'string', enum: ['content', 'files'] },
          maximum: { type: 'integer', minimum: 0 },
          path: { type: 'string' },
        },
        required: ['pattern'],
      },
    }],
  })
  const params = (oai.tools as Array<{ function: { parameters: { properties: Record<string, unknown>; required: string[] } } }>)[0].function.parameters

  assert.deepEqual(
    Object.keys(params.properties).sort(),
    ['format', 'maximum', 'path', 'pattern'],
    'a parameter must never be dropped because its NAME matches a schema keyword',
  )
  // The schema must not contradict itself: everything `required` names still has to exist.
  for (const name of params.required) {
    assert.ok(name in params.properties, `required "${name}" must still be defined`)
  }
  // …while the bound keywords INSIDE those parameters' own schemas are still stripped.
  const serialized = JSON.stringify(params)
  assert.equal(serialized.includes('"maxLength"'), false, 'pattern.maxLength must still be stripped')
  assert.equal(serialized.includes('"minimum"'), false, 'maximum.minimum must still be stripped')
  assert.ok(serialized.includes('"enum"'), 'enum inside a keyword-named parameter still survives')
})

test('mapToOpenAI keeps `enum`, which constrains decoding without emitting any repetition', () => {
  const oai = mapToOpenAI({
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 100,
    tools: [{ name: 'pick', input_schema: { type: 'object', properties: { mode: { type: 'string', enum: ['a', 'b'] } } } }],
  })
  const params = (oai.tools as Array<{ function: { parameters: unknown } }>)[0].function.parameters
  assert.ok(JSON.stringify(params).includes('"enum"'), 'enum is alternation, not repetition — keep it')
})

// ── streamToAnthropic live progress ─────────────────────────────────────────

/** Build a ReadableStream of OpenAI-style SSE bytes from raw line strings. */
function sseStream(lines: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const l of lines) controller.enqueue(enc.encode(l + '\n'))
      controller.close()
    },
  })
}

test('streamToAnthropic publishes prefill % then token counts, and never forwards prompt_progress', async () => {
  const upstream = sseStream([
    'data: {"prompt_progress":{"processed":50,"total":100}}',
    'data: {"prompt_progress":{"processed":100,"total":100}}',
    'data: {"choices":[{"delta":{"content":"Hello"}}]}',
    'data: {"choices":[{"delta":{"content":" world"}}]}',
    'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}',
    'data: [DONE]',
  ])

  const live: LiveProgress[] = []
  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_1', { onLive: (p) => live.push(p) })) {
    events.push(evt)
  }

  // Prefill progress surfaced as a percent, then a running gen token count.
  assert.deepEqual(
    live.filter((p) => p.phase === 'prompt').map((p) => p.pct),
    [50, 100],
  )
  assert.deepEqual(
    live.filter((p) => p.phase === 'gen').map((p) => p.outputTokens),
    [1, 2],
  )

  // The client stream must NOT contain the internal prompt_progress chunks.
  const blob = events.map((e) => e.data).join('\n')
  assert.ok(!blob.includes('prompt_progress'), 'prompt_progress must be consumed, not forwarded')

  // The actual text still streamed through as Anthropic text_delta events.
  assert.ok(blob.includes('Hello') && blob.includes('world'))
})

// ── streamToAnthropic: engine timings reach the usage callback (ADR-300) ─────
//
// This is the Claude Code path. It used to report tokens only, so everything downstream had to
// derive tok/s by dividing by the request's total wall-clock — which counts the OTHER phase's
// time against each rate and read decode ~6x low on a real agentic turn (763 tokens on a 62 s
// request → 12.3 tok/s, against the engine's measured ~78).

test('streamToAnthropic hands the engine\'s own prompt/gen rates to onUsage', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"content":"Hi"}}]}',
    'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":152263,"completion_tokens":763},' +
      '"timings":{"prompt_per_second":2900.5,"predicted_per_second":77.95}}',
    'data: [DONE]',
  ])
  let usage: { inputTokens: number; outputTokens: number; promptTps?: number; genTps?: number } | null = null
  for await (const _ of streamToAnthropic(upstream, 'test-model', 'msg_tps', { onUsage: (u) => { usage = u } })) { /* drain */ }

  assert.ok(usage, 'onUsage must fire')
  const u = usage as unknown as { inputTokens: number; outputTokens: number; promptTps?: number; genTps?: number }
  assert.equal(u.inputTokens, 152263)
  assert.equal(u.outputTokens, 763)
  assert.equal(u.promptTps, 2900.5)
  assert.equal(u.genTps, 77.95)
})

test('streamToAnthropic reports no rates at all when the engine sent none — never a fabricated 0', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"content":"Hi"}}]}',
    'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}',
    'data: [DONE]',
  ])
  let usage: { promptTps?: number; genTps?: number } | null = null
  for await (const _ of streamToAnthropic(upstream, 'test-model', 'msg_tps2', { onUsage: (u) => { usage = u } })) { /* drain */ }

  assert.ok(usage)
  const u = usage as unknown as { promptTps?: number; genTps?: number }
  assert.equal(u.promptTps, undefined)
  assert.equal(u.genTps, undefined)
})

// ── streamToAnthropic tool-call observation (onToolCalls) ───────────────────
//
// The side channel gateway.ts uses to credit a terminal-agent Code session for the edits its CLI
// makes: the CLI applies them inside its own subprocess and never reports back, so this stream is
// the only place the daemon ever sees them. The engine splits one call across many deltas sharing
// a `tool_calls[].index` — `id`/`function.name` only on the first, `function.arguments` in
// fragments after it — so a call is only whole once the stream ends.

test('streamToAnthropic reassembles a tool call whose arguments arrive across several deltas', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"content":"Editing that file."}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"toolu_01","function":{"name":"Edit","arguments":"{\\"file_path\\":"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"/repo/a.ts\\",\\"old_string\\":\\"let x = 1\\""}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":",\\"new_string\\":\\"const x = 2\\"}"}}]}}]}',
    'data: {"choices":[{"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}',
    'data: [DONE]',
  ])

  let calls: { id: string; name: string; input: unknown }[] | null = null
  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_tools', { onToolCalls: (c) => { calls = c } })) {
    events.push(evt)
  }

  assert.ok(calls, 'onToolCalls must fire')
  const observed = calls as unknown as { id: string; name: string; input: Record<string, string> }[]
  assert.equal(observed.length, 1)
  assert.equal(observed[0].id, 'toolu_01')
  assert.equal(observed[0].name, 'Edit', 'the name arrives only on the FIRST delta of the run and must survive the later ones')
  assert.deepEqual(observed[0].input, { file_path: '/repo/a.ts', old_string: 'let x = 1', new_string: 'const x = 2' })

  // Observation only — the client's own stream must be byte-for-byte what it was before: one
  // tool_use block started with the name, then the raw argument fragments as input_json_delta.
  const starts = events.filter((e) => e.event === 'content_block_start').map((e) => JSON.parse(e.data) as { content_block: { type: string; name?: string; id?: string } })
  assert.deepEqual(starts.map((s) => s.content_block.type), ['text', 'tool_use'])
  assert.equal(starts[1].content_block.name, 'Edit')
  const partials = events
    .filter((e) => e.event === 'content_block_delta')
    .map((e) => JSON.parse(e.data) as { delta: { type: string; partial_json?: string } })
    .filter((d) => d.delta.type === 'input_json_delta')
    .map((d) => d.delta.partial_json)
  assert.equal(partials.length, 3, 'each argument fragment is still forwarded unbuffered as it arrives')
  assert.equal(partials.join(''), '{"file_path":"/repo/a.ts","old_string":"let x = 1","new_string":"const x = 2"}')
})

test('streamToAnthropic keeps two tool calls in the same turn apart by their index', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"toolu_a","function":{"name":"Write","arguments":"{\\"file_path\\":\\"/repo/"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"new.ts\\",\\"content\\":\\"hi\\"}"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"toolu_b","function":{"name":"Bash","arguments":"{\\"command\\":"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"\\"ls\\"}"}}]}}]}',
    'data: {"choices":[{"finish_reason":"tool_calls"}]}',
    'data: [DONE]',
  ])

  let calls: { id: string; name: string; input: unknown }[] | null = null
  for await (const _ of streamToAnthropic(upstream, 'test-model', 'msg_tools2', { onToolCalls: (c) => { calls = c } })) { /* drain */ }

  const observed = calls as unknown as { id: string; name: string; input: Record<string, string> }[]
  assert.deepEqual(observed.map((t) => [t.id, t.name]), [['toolu_a', 'Write'], ['toolu_b', 'Bash']])
  assert.deepEqual(observed[0].input, { file_path: '/repo/new.ts', content: 'hi' })
  assert.deepEqual(observed[1].input, { command: 'ls' })
})

// Fires with an EMPTY array rather than not firing at all: the observer's question is "did a real
// turn happen on this session", of which the tool calls are only one part — a text-only reply
// still counts (see observeCodeSessionTurn's optimistic 'done' marking).
test('streamToAnthropic still fires onToolCalls, with an empty list, for a turn with no tool calls', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"content":"No tools needed."}}]}',
    'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":3}}',
    'data: [DONE]',
  ])
  let calls: unknown[] | null = null
  for await (const _ of streamToAnthropic(upstream, 'test-model', 'msg_notools', { onToolCalls: (c) => { calls = c } })) { /* drain */ }
  assert.deepEqual(calls, [])
})

test('streamToAnthropic drops a tool call whose argument fragments never form valid JSON, keeping the rest', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"toolu_trunc","function":{"name":"Edit","arguments":"{\\"file_path\\":\\"/repo/a"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"toolu_ok","function":{"name":"Write","arguments":"{\\"file_path\\":\\"/repo/b.ts\\"}"}}]}}]}',
    'data: {"choices":[{"finish_reason":"tool_calls"}]}',
    'data: [DONE]',
  ])
  let calls: { id: string }[] | null = null
  for await (const _ of streamToAnthropic(upstream, 'test-model', 'msg_trunc', { onToolCalls: (c) => { calls = c } })) { /* drain */ }
  assert.deepEqual((calls as unknown as { id: string }[]).map((t) => t.id), ['toolu_ok'])
})

// The `if (!failed)` guard, from the observer's side. A stream that ERRORS (engine crash, model
// evicted, connection cut) delivered only part of the turn, so its client never received the rest
// of that tool call and never ran it — observing it anyway would credit an edit that provably
// never happened. Throwing from `pull` rather than `controller.error()` (which resets the queue)
// makes the already-enqueued, fully-formed call arrive first, so this pins the guard and not
// merely the absence of data.
test('streamToAnthropic does NOT fire onToolCalls when the stream fails mid-turn', async () => {
  const enc = new TextEncoder()
  const line = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"toolu_dead","function":{"name":"Edit","arguments":"{\\"file_path\\":\\"/repo/a.ts\\"}"}}]}}]}\n'
  let sent = false
  const upstream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) { sent = true; controller.enqueue(enc.encode(line)); return }
      throw new Error('engine stopped mid-stream')
    },
  })

  let fired = false
  let usageFired = false
  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_dead', { onUsage: () => { usageFired = true }, onToolCalls: () => { fired = true } })) {
    events.push(evt)
  }

  assert.equal(fired, false, 'a half-received turn must never be observed as a completed one')
  assert.equal(usageFired, false, 'nor recorded as usage')
  assert.equal(events.at(-1)?.event, 'error', 'the client is told the engine stopped, in place of message_stop')
})

// ── streamToAnthropic: an error the engine reports IN the stream ────────────
// llama-server writes `data: {"error":{...}}` and closes when it fails after streaming began (compute error, slot
// abort, context shift); LiteRT-LM writes `event: response.error` + `data: {"error":"…"}`. Neither has `choices`,
// so both used to be skipped and the half answer ended as a clean end_turn the client took as complete.

for (const [label, lines, expected] of [
  ['llama-server', ['data: {"error":{"code":500,"message":"Compute error at /home/me/models/q.gguf","type":"server_error"}}'], 'Compute error at <path>'],
  ['LiteRT-LM', ['event: response.error', 'data: {"error":"RuntimeError: Compute error at /home/me/models/q.gguf"}'], 'RuntimeError: Compute error at <path>'],
] as const) {
  test(`streamToAnthropic turns a mid-stream ${label} error into an error event, not end_turn`, async () => {
    const upstream = sseStream([
      'data: {"choices":[{"delta":{"content":"Half an ans"}}]}',
      ...lines,
    ])
    let usageFired = false
    let toolCallsFired = false
    const events: { event: string; data: string }[] = []
    for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_engine_err', {
      onUsage: () => { usageFired = true },
      onToolCalls: () => { toolCallsFired = true },
      redact: (t) => t.replace('/home/me/models/q.gguf', '<path>'),
    })) events.push(evt)

    assert.equal(events.at(-1)?.event, 'error')
    assert.deepEqual(JSON.parse(events.at(-1)!.data), { type: 'error', error: { type: 'api_error', message: expected } })
    assert.ok(!events.some((e) => e.event === 'message_delta' || e.event === 'message_stop'), 'no clean finish after the error')
    assert.equal(usageFired, false, 'a failed turn is not recorded as a completed one')
    assert.equal(toolCallsFired, false)
  })
}

// ── streamToAnthropic: a stream the engine cut off ─────────────────────────
// An engine that goes away mid-reply sends no final chunk (finish_reason) and no `[DONE]`. A chunked body cut off by a
// closed socket rejects the read, which was already an error event; a body delimited by the connection's close
// (Python's http.server, under mlx-lm's server) just ends, as does a chunked body the engine ended early, and both
// ended as a clean end_turn: a truncated answer the client took as complete.

const CUT_OFF = { type: 'error', error: { type: 'api_error', message: 'The engine closed the stream before the reply was complete.' } }

test('streamToAnthropic turns a stream that ends with no final chunk and no [DONE] into an error event, not end_turn', async () => {
  const upstream = sseStream(['data: {"choices":[{"delta":{"content":"Half an ans"}}]}'])
  let usageFired = false
  let toolCallsFired = false
  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_cut', {
    onUsage: () => { usageFired = true },
    onToolCalls: () => { toolCallsFired = true },
  })) events.push(evt)

  assert.deepEqual(JSON.parse(events.at(-1)!.data), CUT_OFF)
  assert.ok(!events.some((e) => e.event === 'message_delta' || e.event === 'message_stop'), 'no clean finish')
  assert.equal(usageFired, false, 'a cut-off turn is not recorded as a completed one')
  assert.equal(toolCallsFired, false)
})

test('streamToAnthropic: an engine that closes the connection mid-reply (a close-delimited body) gets an error event', async () => {
  const server = createServer((_req, res) => {
    // Python's http.server shape: no content-length and no chunked encoding, so the close is what ends the body.
    res.useChunkedEncodingByDefault = false
    res.shouldKeepAlive = false
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"Half an ans"}}]}\n\n')
    setTimeout(() => res.socket?.destroy(), 20) // the engine process died
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`)
    const events: { event: string; data: string }[] = []
    for await (const evt of streamToAnthropic(res.body!, 'test-model', 'msg_socket')) events.push(evt)

    assert.deepEqual(JSON.parse(events.at(-1)!.data), CUT_OFF)
    assert.ok(!events.some((e) => e.event === 'message_delta' || e.event === 'message_stop'), 'no clean finish')
  } finally {
    server.close()
  }
})

test('streamToAnthropic: a final chunk with a finish_reason ends cleanly even without [DONE]', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"content":"All of it."}}]}',
    'data: {"choices":[{"finish_reason":"length"}],"usage":{"prompt_tokens":4,"completion_tokens":3}}',
  ])
  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_no_done')) events.push(evt)

  assert.deepEqual(events.slice(-2).map((e) => e.event), ['message_delta', 'message_stop'])
  assert.equal((JSON.parse(events.at(-2)!.data) as { delta: { stop_reason: string } }).delta.stop_reason, 'max_tokens')
})

// ── streamToAnthropic: content block indices stay well-formed ───────────────
// One block open at a time, indices strictly sequential, every delta/stop on the open block. Claude Code's
// accumulator assigns by index on start and throws "Content block not found" on a delta/stop for an unknown one.

function blockTypes(events: { event: string; data: string }[]): string[] {
  let open = -1
  let next = 0
  const types: string[] = []
  for (const e of events) {
    if (!e.event.startsWith('content_block_')) continue
    const d = JSON.parse(e.data) as { index: number; content_block?: { type: string } }
    if (e.event === 'content_block_start') {
      assert.equal(open, -1, `block ${d.index} started while block ${open} is still open`)
      assert.equal(d.index, next, 'block indices are sequential')
      open = d.index
      next++
      types.push(d.content_block!.type)
    } else {
      assert.equal(d.index, open, `${e.event} for block ${d.index}, but the open block is ${open}`)
      if (e.event === 'content_block_stop') open = -1
    }
  }
  assert.equal(open, -1, 'every block is stopped')
  return types
}

const toolDelta = (index: number, id: string) =>
  `data: {"choices":[{"delta":{"tool_calls":[{"index":${index},"id":"${id}","function":{"name":"Read","arguments":"{}"}}]}}]}`

test('streamToAnthropic closes a tool_use block before text that follows it (between parallel calls, and trailing)', async () => {
  const upstream = sseStream([
    toolDelta(0, 'toolu_a'),
    'data: {"choices":[{"delta":{"content":"Now the second file:"}}]}',
    toolDelta(1, 'toolu_b'),
    'data: {"choices":[{"delta":{"content":"Done."}}]}',
    'data: {"choices":[{"finish_reason":"tool_calls"}]}',
    'data: [DONE]',
  ])
  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_interleave')) events.push(evt)
  assert.deepEqual(blockTypes(events), ['tool_use', 'text', 'tool_use', 'text'])
})

test('streamToAnthropic closes an open text or tool_use block before reasoning that follows it', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"content":"Let me check."}}]}',
    'data: {"choices":[{"delta":{"reasoning_content":"Which file?"}}]}',
    toolDelta(0, 'toolu_a'),
    'data: {"choices":[{"delta":{"reasoning_content":"And then?"}}]}',
    'data: {"choices":[{"delta":{"content":"Answer."}}]}',
    'data: [DONE]',
  ])
  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_reason_after')) events.push(evt)
  assert.deepEqual(blockTypes(events), ['text', 'thinking', 'tool_use', 'thinking', 'text'])
})

// ── streamToAnthropic usage mapping ─────────────────────────────────────────

async function cacheReadFromTimings(timingsJson: string): Promise<number> {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"content":"Hi"}}]}',
    `data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":50},"timings":${timingsJson}}`,
    'data: [DONE]',
  ])
  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_2')) events.push(evt)
  const delta = events.find((e) => e.event === 'message_delta')
  assert.ok(delta, 'message_delta event must be emitted')
  const parsed = JSON.parse(delta!.data) as { usage: { input_tokens: number; cache_read_input_tokens: number } }
  // input_tokens is the NON-cached remainder (prompt_tokens 100 − cache 20), not the
  // full prompt — Anthropic's usage fields are disjoint, so the cached prefix must not
  // be counted in both input_tokens and cache_read_input_tokens.
  assert.equal(parsed.usage.input_tokens, 80)
  return parsed.usage.cache_read_input_tokens
}

test('streamToAnthropic reads cache-reuse from `cache_n` (current llama.cpp field)', async () => {
  assert.equal(await cacheReadFromTimings('{"cache_n":20}'), 20)
})

test('streamToAnthropic still honors legacy `prompt_n_reuse` (older builds)', async () => {
  assert.equal(await cacheReadFromTimings('{"prompt_n_reuse":20}'), 20)
})

test('streamToAnthropic prefers `cache_n` over a stale `prompt_n_reuse`', async () => {
  assert.equal(await cacheReadFromTimings('{"cache_n":20,"prompt_n_reuse":0}'), 20)
})

test('streamToAnthropic emits cache_read_input_tokens: 0 when no timings field', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"content":"Hi"}}]}',
    'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":80,"completion_tokens":30}}',
    'data: [DONE]',
  ])

  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_3')) {
    events.push(evt)
  }

  const delta = events.find((e) => e.event === 'message_delta')
  assert.ok(delta, 'message_delta event must be emitted')
  const parsed = JSON.parse(delta!.data) as { usage: { output_tokens: number; input_tokens: number; cache_read_input_tokens: number } }
  assert.equal(parsed.usage.output_tokens, 30)
  assert.equal(parsed.usage.input_tokens, 80)
  assert.equal(parsed.usage.cache_read_input_tokens, 0)
})

// ── keep-alive pings during a slow prefill (founder-reported: Claude Code shows "Waiting for
// API response, retrying in <n> minutes" while the model is still in prefill) ───────────────
//
// Claude Code's own idle-stream watchdog fires once 20s pass with no bytes at all on the
// response stream. This gateway sent nothing until the engine's first real chunk, so any
// local-model prefill over 20s (routine on a large/uncached prompt on consumer hardware) looked
// identical to a stalled connection — even though the engine was working the whole time.

test('waitOrPing: resolves "data" once the pending promise settles well within the window', async () => {
  const pending = Promise.resolve('ok')
  assert.equal(await waitOrPing(pending, 50), 'data')
})

test('waitOrPing: resolves "ping" when the pending promise has not settled by the deadline', async () => {
  const pending = new Promise((resolve) => setTimeout(() => resolve('ok'), 200))
  assert.equal(await waitOrPing(pending, 10), 'ping')
})

test('waitOrPing: a pending promise that eventually REJECTS still resolves "data", not a throw', async () => {
  const pending = Promise.reject(new Error('engine crashed'))
  // Prevent Node's own unhandled-rejection reporting for this deliberately-rejected promise —
  // waitOrPing attaches its own handler, but the original `pending` reference is also awaited
  // by real callers afterward (streamToAnthropic re-awaits it to surface the real error).
  pending.catch(() => { /* the real caller's job, not this assertion's */ })
  assert.equal(await waitOrPing(pending, 50), 'data')
})

// ── pingWhilePending (ADR-347: generalizes the same fixed-schedule ping loop to gateway.ts's
// engine-slot queue wait and fetch() call, not just streamToAnthropic's own read loop — a
// queued Task-tool sub-agent is exactly as silent to the client as a slow prefill was) ────────

/** Steps the fake clock 1 ms at a time, and lets the promise chain run between steps (`setImmediate` stays real). */
async function advance(t: TestContext, ms: number): Promise<void> {
  for (let i = 0; i < ms; i++) {
    await setImmediate()
    t.mock.timers.tick(1)
  }
  await setImmediate()
}

test('pingWhilePending: resolves to the pending value with no pings when it settles well within the window', async () => {
  let pings = 0
  const result = await pingWhilePending(Promise.resolve('ok'), () => { pings++ }, 50)
  assert.equal(result, 'ok')
  assert.equal(pings, 0)
})

test('pingWhilePending: pings on a fixed schedule while genuinely queued, then resolves once it settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let pings = 0
  const pending = new Promise((resolve) => setTimeout(() => resolve('granted'), 90))
  const result = pingWhilePending(pending, () => { pings++ }, 20)
  await advance(t, 90)
  assert.equal(await result, 'granted')
  assert.equal(pings, 4, 'one ping each at 20, 40, 60 and 80 ms')
})

test('pingWhilePending: propagates a rejection (e.g. a gate timeout) rather than swallowing it', async () => {
  const pending = Promise.reject(new Error('gate_acquire_timeout'))
  await assert.rejects(() => pingWhilePending(pending, () => {}, 50), /gate_acquire_timeout/)
})

test('pingWhilePending: a throwing emitPing rejects the whole wait immediately (the connection is gone)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const pending = new Promise((resolve) => setTimeout(() => resolve('ok'), 45))
  let attempts = 0
  const settled = pingWhilePending(pending, () => { attempts++; throw new Error('client write failed') }, 20)
    .catch((e: Error) => e.message)
  await advance(t, 45)
  const result = await settled
  // A throwing emitPing rejects the whole wait immediately (the SSE write itself failed, so the
  // connection is gone) rather than silently continuing to poll a dead connection.
  assert.equal(result, 'client write failed')
  assert.ok(attempts >= 1)
})

test('pingWhilePending: a resource `pending` resolves to is drained via onOrphan when emitPing fails first (review-caught leak, ADR-347)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  // Mirrors gateway.ts's real shape: `pending` is a GenerationGate.acquire() that eventually
  // GRANTS a release function, but the client connection died first (emitPing threw) so nothing
  // else will ever call it. Without onOrphan, that grant is silently abandoned — permanently
  // shrinking the daemon's effective engine-slot capacity by one for its whole remaining life.
  let released = false
  const release = () => { released = true }
  const pending = new Promise<() => void>((resolve) => setTimeout(() => resolve(release), 45))
  const rejected = assert.rejects(
    () => pingWhilePending(pending, () => { throw new Error('client gone') }, 20, (rel) => rel()),
    /client gone/,
  )
  await advance(t, 20)
  await rejected
  assert.equal(released, false, 'the ping must fail before the grant')
  await advance(t, 25) // the grant lands at 45 ms
  assert.equal(released, true, 'the orphaned release must still be called, not leaked')
})

test('messageStartEvent: same shape streamToAnthropic used to yield inline, for gateway.ts to send ahead of the queue wait (ADR-347)', () => {
  const evt = messageStartEvent('msg_abc123', 'local-model')
  assert.equal(evt.event, 'message_start')
  const parsed = JSON.parse(evt.data) as { type: string; message: { id: string; role: string; model: string; content: unknown[] } }
  assert.equal(parsed.type, 'message_start')
  assert.equal(parsed.message.id, 'msg_abc123')
  assert.equal(parsed.message.role, 'assistant')
  assert.equal(parsed.message.model, 'local-model')
  assert.deepEqual(parsed.message.content, [])
})

test('streamToAnthropic: skipMessageStart omits the event the caller already sent itself', async () => {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  const events = []
  for await (const evt of streamToAnthropic(stream, 'local-model', 'msg_1', { skipMessageStart: true })) {
    events.push(evt.event)
  }
  assert.ok(!events.includes('message_start'), 'message_start must not be sent twice')
  assert.ok(events.includes('content_block_start'), 'the real content must still stream normally')
})

test('streamToAnthropic emits ping frames while the upstream stalls, before any real data arrives', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const enc = new TextEncoder()
  const upstream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Simulates a slow local-model prefill: nothing at all for a stretch longer than several
      // ping intervals, then the real turn arrives.
      setTimeout(() => {
        controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n'))
        controller.enqueue(enc.encode('data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n'))
        controller.enqueue(enc.encode('data: [DONE]\n'))
        controller.close()
      }, 65)
    },
  })

  const events: { event: string; data: string }[] = []
  // A 20ms interval, to observe several pings during the simulated 65ms stall.
  const drained = (async () => {
    for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_ping', { pingIntervalMs: 20 })) {
      events.push(evt)
    }
  })()
  await advance(t, 65)
  await drained

  const pings = events.filter((e) => e.event === 'ping')
  assert.equal(pings.length, 3, 'one ping each at 20, 40 and 60 ms of the stall')
  for (const p of pings) assert.deepEqual(JSON.parse(p.data), { type: 'ping' })
  // The real turn still streamed through normally after the stall ended.
  const blob = events.map((e) => e.data).join('\n')
  assert.ok(blob.includes('Hi'))
  assert.equal(events.at(-1)?.event, 'message_stop')
})

test('streamToAnthropic still pings on schedule when the upstream sends frequent progress-only chunks (real bug, live-verified)', async () => {
  // The FIRST version of this fix raced a fresh full interval against reader.read() on every
  // iteration, which passed a mocked single-delay stream but measured FALSE against the real
  // engine: llama-server streams a `prompt_progress` chunk every few hundred ms throughout
  // prefill, each one resolving `reader.read()` almost instantly and restarting the race before
  // the ping timer could ever fire — even though none of those chunks reach the client (they're
  // consumed for `onLive` only, never forwarded). This simulates exactly that: many small,
  // fast-resolving, content-free reads spanning well longer than the ping interval.
  const enc = new TextEncoder()
  let sent = 0
  const TOTAL_CHUNKS = 12
  const CHUNK_GAP_MS = 6 // fast — each read resolves well within the ping interval
  const upstream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (sent < TOTAL_CHUNKS) {
        await new Promise((r) => setTimeout(r, CHUNK_GAP_MS))
        controller.enqueue(enc.encode(`data: {"prompt_progress":{"processed":${sent + 1},"total":${TOTAL_CHUNKS}}}\n`))
        sent++
        return
      }
      controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n'))
      controller.enqueue(enc.encode('data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n'))
      controller.enqueue(enc.encode('data: [DONE]\n'))
      controller.close()
    },
  })

  const events: { event: string; data: string }[] = []
  // 12 chunks * 6ms ≈ 72ms of progress-only traffic; a 20ms ping interval should still fire
  // multiple times across that span if the schedule is truly fixed rather than reset per-read.
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_ping2', { pingIntervalMs: 20 })) {
    events.push(evt)
  }

  const pings = events.filter((e) => e.event === 'ping')
  assert.ok(pings.length >= 2, `expected pings despite frequent progress-only reads, got ${pings.length}`)
  const blob = events.map((e) => e.data).join('\n')
  assert.ok(blob.includes('Hi'), 'the real turn still streamed through after the progress-only run')
})

test('streamToAnthropic emits NO ping frames on an ordinary fast turn', async () => {
  const upstream = sseStream([
    'data: {"choices":[{"delta":{"content":"Hello"}}]}',
    'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}',
    'data: [DONE]',
  ])
  const events: { event: string; data: string }[] = []
  for await (const evt of streamToAnthropic(upstream, 'test-model', 'msg_fast', { pingIntervalMs: 10_000 })) {
    events.push(evt)
  }
  assert.equal(events.filter((e) => e.event === 'ping').length, 0)
})
