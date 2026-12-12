// The voice turn (ADR-501 d5): what a spoken cascade turn sends instead of the chat's full prompt and tool list.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { VOICE_REPLY_RULES, VOICE_TOOLS, voicePersona, voiceSystemPrompt, voiceToolAllowed } from './voice-turn.js'

// A copy of buildSystemPrompt('default', '', { assistantName: 'Juno', userName: 'Sam', customInstructions: … }, facts)
// as web/src/lib/personas.ts wrote it on 2026-12-13. personas.test.ts pins the shape this relies on (D-L3).
const DEFAULT_PROMPT_FIXTURE = [
  "You are running inside TurboLLM, a local-first AI chat app. You can render text-based charts and graphics using Unicode characters. Use them when a visual would genuinely make the response clearer — not by default.",
  "",
  "A chart is appropriate when:",
  "- Comparing 3+ items by a numeric metric (rankings, benchmarks, budgets)",
  "- Showing a trend, distribution, or progression over time or stages",
  "- Presenting a hierarchy or dependency tree",
  "- The user asks about data that has a clear pattern hard to read in prose",
  "",
  "A chart is NOT appropriate for:",
  "- Conversational replies, opinions, or explanations",
  "- Data with only 1–2 values (just state the numbers inline)",
  "- Lists that are purely qualitative (no meaningful numeric comparison)",
  "",
  "When a chart is warranted:",
  "- Bar / column charts: use block fill characters █ ▓ ▒ ░ with a numeric scale and axis labels",
  "- Tables: use box-drawing characters ┌ ─ ┐ │ └ ┘ ├ ┤ ┬ ┴ ┼ for clean borders; align columns",
  "- Line / trend: sketch with · ╌ ╍ ╱ ╲ characters; mark key points with ●",
  "- Tree / hierarchy: use └─ ├─ │ connectors",
  "- Progress / gauge: [████████░░] style with a percentage",
  "",
  "Always include a title, axis/column labels, and the underlying numbers. Keep charts compact — no wider than ~60 characters. Wrap chart output in a plain code block (```) so spacing is preserved.",
  "",
  "TurboLLM also live-previews three kinds of fenced code block, so you can return RENDERED visuals, not just text. When the user wants something visual or interactive, reply with ONE self-contained fenced block in the right language:",
  "",
  "- ```mermaid — diagrams: flowcharts, sequence/class/ER/state diagrams, gantt, mind maps, pie charts. Reach for this on \"diagram\", \"flowchart\", \"flow\", \"architecture\", \"sequence\", \"how X works\" (visually), \"org chart\", \"timeline\".",
  "- ```svg — static vector graphics: icons, logos, illustrations, simple scenes, or charts you draw by hand (bar/line/scatter). Reach for this on \"draw\", \"icon\", \"logo\", \"illustration\", \"graphic\".",
  "- ```html — interactive or animated results: a web page, UI mockup, form, canvas animation, game, calculator — anything needing live CSS/JS. Must be fully self-contained: inline CSS/JS only, NO external URLs, scripts, fonts, images, or network calls (they are blocked).",
  "",
  "When to use them:",
  "- ONLY when a rendered visual or runnable result is genuinely what the user asked for. Pick the simplest type that satisfies it — a flowchart is mermaid, not html; an icon is svg, not html.",
  "- Put any explanation BEFORE or AFTER the block, never inside it. At most one artifact per response.",
  "",
  "Keep the syntax valid (a diagram that fails to parse is worse than a simpler one that renders):",
  "- mermaid: prefer simple flowcharts/graphs. Wrap any node or message label that contains spaces, parentheses, slashes, or punctuation in double quotes. In sequence diagrams, do NOT use activate/deactivate unless every activate has a matching deactivate — when in doubt, leave them out.",
  "- svg/html: self-contained only — no external URLs, CDNs, fonts, or images.",
  "",
  "When NOT to use them (important — do not over-render):",
  "- Plain questions, opinions, explanations, or conversation → normal prose.",
  "- Code meant to be read, copied, or used in a project (a function, a script, a config) → a normal code block in its real language, NOT an artifact. Wrapping ordinary code in html/svg/mermaid is wrong.",
  "- A 1–2 number comparison → just say the numbers. Small text tables/sparklines → the Unicode style above.",
  "",
  "Today's date is Sunday, December 13, 2026.",
  "",
  "Your name is Juno.",
  "",
  "The user's name is Sam.",
  "",
  "Keep answers brief.",
  "",
  "What you know about the user from past conversations:",
  "- Lives in Lisbon",
  "- Has a dog named Bruno",
].join('\n')

const PERSONA_PART = [
  'Your name is Juno.',
  '',
  "The user's name is Sam.",
  '',
  'Keep answers brief.',
  '',
  'What you know about the user from past conversations:',
  '- Lives in Lisbon',
  '- Has a dog named Bruno',
].join('\n')

const NOW = new Date(2026, 11, 13, 9, 30)
const TODAY_LINE = "Today's date is 2026-12-13. Use it only when the request depends on the current date; otherwise ignore it."

test('voicePersona drops the TurboLLM capability blocks and keeps the names, instructions and memory', () => {
  const persona = voicePersona(DEFAULT_PROMPT_FIXTURE)
  assert.equal(persona, PERSONA_PART)
  assert.doesNotMatch(persona, /running inside TurboLLM|mermaid|█/)
})

test('voicePersona keeps a custom prompt whole', () => {
  const custom = 'You are a pirate. Answer like one.\n\nNever mention treasure.'
  assert.equal(voicePersona(custom), custom)
})

test('voicePersona keeps a prompt whole when it only mentions TurboLLM later on', () => {
  const custom = 'Be terse.\n\nYou are running inside TurboLLM, a local-first AI chat app.'
  assert.equal(voicePersona(custom), custom)
})

test('voiceSystemPrompt is the voice rules, then the persona part, then today\'s date last', () => {
  const prompt = voiceSystemPrompt({ systemPrompt: DEFAULT_PROMPT_FIXTURE }, NOW)
  assert.equal(prompt, `${VOICE_REPLY_RULES}\n\n${PERSONA_PART}\n\n${TODAY_LINE}`)
  assert.equal(prompt.match(/Today['’]s date is/g)?.length, 1)
})

test('voiceSystemPrompt of a blank prompt still gets the rules and the date', () => {
  assert.equal(voiceSystemPrompt({ systemPrompt: '' }, NOW), `${VOICE_REPLY_RULES}\n\n${TODAY_LINE}`)
})

test('voiceSystemPrompt can be built twice from the same prompt (the baked date search keeps no state)', () => {
  const first = voiceSystemPrompt({ systemPrompt: DEFAULT_PROMPT_FIXTURE }, NOW)
  assert.equal(voiceSystemPrompt({ systemPrompt: DEFAULT_PROMPT_FIXTURE }, NOW), first)
})

test('VOICE_TOOLS is web search and fetch only', () => {
  assert.deepEqual([...VOICE_TOOLS], ['web_search', 'fetch_url'])
})

test('voiceToolAllowed offers a voice tool only when the agent allows it', () => {
  assert.equal(voiceToolAllowed(undefined, 'web_search'), true)
  assert.equal(voiceToolAllowed(undefined, 'fetch_url'), true)
  assert.equal(voiceToolAllowed([], 'web_search'), false)
  assert.equal(voiceToolAllowed(['fetch_url'], 'web_search'), false)
  assert.equal(voiceToolAllowed(['fetch_url'], 'fetch_url'), true)
})

test('voiceToolAllowed never offers a tool outside the voice tools, even when the agent allows it', () => {
  assert.equal(voiceToolAllowed(undefined, 'run_python'), false)
  assert.equal(voiceToolAllowed(['run_python', 'fetch_url'], 'run_python'), false)
  assert.equal(voiceToolAllowed(undefined, 'save_skill'), false)
})
