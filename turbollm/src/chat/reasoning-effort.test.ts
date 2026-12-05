// Unit coverage for the one shared client-value parser (see reasoning-effort.ts's own doc
// comment: every caller from client JSON to an engine request must go through this rather
// than forwarding a client-supplied string directly, since Qwen3.8's chat template
// `raise_exception`s on anything outside 'low'/'medium'/'xhigh').
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitReasoningEffort, parseReasoningEffort, reasoningLevelsFor, type ReasoningEffort } from './reasoning-effort'
import type { ReasoningLevels } from '../models/reasoning-levels'
import type { Deps } from '../deps'

test('parseReasoningEffort accepts the five canonical values verbatim', () => {
  assert.equal(parseReasoningEffort('off'), 'off')
  assert.equal(parseReasoningEffort('low'), 'low')
  assert.equal(parseReasoningEffort('medium'), 'medium')
  assert.equal(parseReasoningEffort('high'), 'high')
  assert.equal(parseReasoningEffort('xhigh'), 'xhigh')
})

test("parseReasoningEffort keeps the OpenAI-standard 'high' as 'high'; fitReasoningEffort maps it per model (GitHub #213)", () => {
  // Generic OpenAI-compatible clients (opencode, LiteLLM, plain SDK scripts) speak the
  // standard low/medium/high vocabulary — 'high' is not a value the template itself
  // recognizes (it would raise_exception), so it must be fitted to the model's own levels
  // (fitReasoningEffort) rather than rejected outright.
  assert.equal(parseReasoningEffort('high'), 'high')
})

test('parseReasoningEffort rejects anything else, including near-misses and non-strings', () => {
  for (const bad of ['xhigh ', 'Low', 'HIGH', 'ultra', '', null, undefined, 42, {}, ['low']]) {
    assert.equal(parseReasoningEffort(bad), undefined, `expected undefined for ${JSON.stringify(bad)}`)
  }
})

test('parseReasoningEffort does not resolve inherited Object.prototype members as an alias', () => {
  // A plain-object alias lookup (`ALIASES[value]`) would resolve these to inherited
  // Object.prototype members instead of undefined — a function for most of them, the
  // prototype object itself for '__proto__' — which a caller then writes straight into
  // `chat_template_kwargs.reasoning_effort`, crashing the engine's template on a non-string
  // value. None of these are valid reasoning-effort values; all must come back undefined.
  for (const key of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString']) {
    assert.equal(parseReasoningEffort(key), undefined, `expected undefined for prototype key ${JSON.stringify(key)}`)
  }
})

// GitHub #213 follow-up, reported against v1.12.6 — which already shipped the 'high' alias
// above, so this is a distinct gap, not a regression of it. OpenAI's enum also carries 'none'
// (reason not at all) and 'minimal' (lowest tier). Neither was mapped, so both parsed to
// undefined; gateway.ts always deletes the raw top-level key, so an opencode client asking
// for no reasoning had the parameter silently dropped instead of thinking being turned off.
test("parseReasoningEffort maps OpenAI's 'none' onto this control's own 'off' (GitHub #213 follow-up)", () => {
  assert.equal(parseReasoningEffort('none'), 'off')
})

test("parseReasoningEffort maps OpenAI's 'minimal' onto the nearest real level, 'low'", () => {
  assert.equal(parseReasoningEffort('minimal'), 'low')
})

test("the aliases stay one-way: Qwen3.8's own values never resolve to an OpenAI spelling", () => {
  // 'off'/'low'/'medium'/'xhigh' must keep round-tripping verbatim now that more OpenAI
  // spellings collapse onto them — an alias must never shadow a template-native value.
  for (const native of ['off', 'low', 'medium', 'high', 'xhigh']) {
    assert.equal(parseReasoningEffort(native), native)
  }
})

const QWEN4: ReasoningLevels = { efforts: ['xhigh', 'high', 'low', 'off'], defaultEffort: 'high' }
const QWEN38: ReasoningLevels = { efforts: ['xhigh', 'medium', 'low'], defaultEffort: 'xhigh' }

// The case table web/src/lib/reasoning-levels.test.ts reuses verbatim (ruling R2).
const FIT_CASES: Array<{ name: string; effort: ReasoningEffort; levels: ReasoningLevels | undefined; expected: ReasoningEffort | undefined }> = [
  { name: 'fit medium to qwen4 levels gives undefined (high is the default)', effort: 'medium', levels: QWEN4, expected: undefined },
  { name: 'fit low to qwen4 gives low', effort: 'low', levels: QWEN4, expected: 'low' },
  { name: 'fit xhigh to qwen4 gives xhigh', effort: 'xhigh', levels: QWEN4, expected: 'xhigh' },
  { name: 'fit high to qwen4 gives undefined (its default)', effort: 'high', levels: QWEN4, expected: undefined },
  { name: 'fit high to qwen3.8 gives undefined (xhigh is its default)', effort: 'high', levels: QWEN38, expected: undefined },
  { name: 'fit medium to qwen3.8 gives medium', effort: 'medium', levels: QWEN38, expected: 'medium' },
  { name: 'fit low to qwen3.8 gives low', effort: 'low', levels: QWEN38, expected: 'low' },
  { name: 'fit xhigh to qwen3.8 gives undefined (its default)', effort: 'xhigh', levels: QWEN38, expected: undefined },
  { name: 'off passes through with qwen4 levels', effort: 'off', levels: QWEN4, expected: 'off' },
  { name: 'off passes through with qwen3.8 levels', effort: 'off', levels: QWEN38, expected: 'off' },
  { name: 'off passes through with no levels', effort: 'off', levels: undefined, expected: 'off' },
  { name: 'no levels keeps legacy mapping: high becomes xhigh', effort: 'high', levels: undefined, expected: 'xhigh' },
  { name: 'no levels keeps legacy mapping: low stays low', effort: 'low', levels: undefined, expected: 'low' },
  { name: 'no levels keeps legacy mapping: medium stays medium', effort: 'medium', levels: undefined, expected: 'medium' },
  { name: 'no levels keeps legacy mapping: xhigh stays xhigh', effort: 'xhigh', levels: undefined, expected: 'xhigh' },
  // A default that is not one of the accepted levels is treated as absent: the level is sent, not omitted.
  { name: 'a default outside efforts is treated as absent: xhigh fits to medium and is sent', effort: 'xhigh', levels: { efforts: ['low', 'medium'], defaultEffort: 'xhigh' }, expected: 'medium' },
  { name: 'a default outside efforts is treated as absent: medium is sent', effort: 'medium', levels: { efforts: ['low', 'medium'], defaultEffort: 'high' }, expected: 'medium' },
  { name: 'no default: low is sent', effort: 'low', levels: { efforts: ['low', 'medium'], defaultEffort: null }, expected: 'low' },
  { name: 'ties go up: medium on low/high gives high', effort: 'medium', levels: { efforts: ['low', 'high'], defaultEffort: null }, expected: 'high' },
  { name: 'a single accepted level takes every effort', effort: 'xhigh', levels: { efforts: ['low'], defaultEffort: null }, expected: 'low' },
  { name: 'no rankable level (only off) sends nothing', effort: 'high', levels: { efforts: ['off'], defaultEffort: null }, expected: undefined },
]

for (const c of FIT_CASES) {
  test(c.name, () => {
    assert.equal(fitReasoningEffort(c.effort, c.levels), c.expected)
  })
}

const QWEN4_ROW = { reasoningEfforts: ['xhigh', 'high', 'low', 'off'], reasoningEffortDefault: 'high' }

function levelsDeps(over: { scanner?: Record<string, unknown>; advertised?: Record<string, unknown> }): Deps {
  return {
    manager: { status: () => ({ model: { key: 'local' } }) },
    scanner: { get: (k: string) => over.scanner?.[k] },
    remoteCatalog: { modelOn: (_link: string, key: string) => over.advertised?.[key] },
  } as unknown as Deps
}

test('reasoningLevelsFor reads the loaded local model, a pool slot by its library key, and a linked host by what it advertised', () => {
  const d = levelsDeps({ scanner: { local: QWEN4_ROW }, advertised: { 'rig-model': QWEN4_ROW } })
  assert.deepEqual(reasoningLevelsFor(d, {}), { efforts: QWEN4_ROW.reasoningEfforts, defaultEffort: 'high' })
  assert.equal(reasoningLevelsFor(d, { libraryKey: 'other' }), undefined)
  const remote = { linkId: 'l1', baseUrl: 'http://h', token: 't', modelKey: 'rig-model' }
  assert.deepEqual(reasoningLevelsFor(d, { remote }), { efforts: QWEN4_ROW.reasoningEfforts, defaultEffort: 'high' })
  assert.equal(reasoningLevelsFor(d, { remote: { ...remote, modelKey: 'unadvertised' } }), undefined, 'no advertised levels: legacy mapping applies')
})
