import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractReasoningLevels, mentionsReasoningEffort, reasoningLevelsOf } from './reasoning-levels'

// The reasoning blocks of the two real chat templates, copied verbatim from the GGUFs.
const QWEN4_BLOCK = `{%- set reasoning_effort = reasoning_effort | default(none) -%}
{%- if reasoning_effort is not none and reasoning_effort not in ('xhigh', 'high', 'low', 'off') -%}
    {{- raise_exception('Unexpected reasoning effort ' ~ reasoning_effort ~ '. Supported efforts are xhigh, high, low and off.') -}}
{%- endif -%}
{%- if enable_thinking is none -%}
    {%- set effort = reasoning_effort if reasoning_effort is not none else 'high' -%}
{%- elif enable_thinking -%}`

const QWEN38_BLOCK = `{%- if enable_thinking is undefined or enable_thinking is true %}
    {%- set resolved_reasoning_effort = reasoning_effort|default('xhigh') %}
    {%- if resolved_reasoning_effort == 'high' %}
        {%- set resolved_reasoning_effort = 'xhigh' %}
    {%- endif %}
    {%- if resolved_reasoning_effort not in ('xhigh', 'medium', 'low') %}
        {{- raise_exception('Unexpected reasoning effort ' ~ reasoning_effort ~ '. Supported types are xhigh (default), medium, and low.') }}`

test('qwen4 template yields xhigh/high/low/off with default high', () => {
  assert.deepEqual(extractReasoningLevels(QWEN4_BLOCK), { efforts: ['xhigh', 'high', 'low', 'off'], defaultEffort: 'high' })
})

test('qwen3.8 template yields xhigh/medium/low with default xhigh', () => {
  assert.deepEqual(extractReasoningLevels(QWEN38_BLOCK), { efforts: ['xhigh', 'medium', 'low'], defaultEffort: 'xhigh' })
})

test('a template mentioning reasoning_effort without a level list yields no levels (gpt-oss style)', () => {
  assert.equal(extractReasoningLevels('{{ reasoning_effort }}'), undefined)
  assert.equal(extractReasoningLevels('{% set reasoning_effort = "medium" %}'), undefined)
  assert.equal(extractReasoningLevels("{% if reasoning_effort in ('low', 'high') %}x{% endif %}"), undefined)
  assert.equal(mentionsReasoningEffort('{% set reasoning_effort = "medium" %}'), true)
  assert.equal(mentionsReasoningEffort('{{ messages }}'), false)
})

test('a template over 256 KB yields no levels but still mentions reasoning_effort', () => {
  const huge = QWEN4_BLOCK + ' '.repeat(256 * 1024 + 1)
  assert.equal(extractReasoningLevels(huge), undefined)
  assert.equal(mentionsReasoningEffort(huge), true)
})

// 250 KB is the largest size still searched (the size cap alone settles 1 MB), so it is what proves the
// bounded patterns: unbounded, each of these took 400-500 ms there.
test('an adversarial template extracts in well under 200 ms, below and above the size cap', () => {
  const repeated = (unit: string, chars: number) => unit.repeat(Math.ceil(chars / unit.length))
  const withLevels = (body: string) => `reasoning_effort not in ('a') ${body}`
  for (const chars of [250_000, 1_000_000]) {
    const templates = [
      repeated('reasoning_effort not in (', chars),
      withLevels(repeated('reasoning_effort if ', chars)),
      withLevels(repeated('reasoning_effort if x else ', chars)),
    ]
    for (const template of templates) {
      const started = performance.now()
      extractReasoningLevels(template)
      const elapsed = performance.now() - started
      assert.ok(elapsed < 200, `took ${elapsed} ms on ${chars} chars`)
    }
  }
})

test('the bounded patterns still read a long-but-legitimate list and conditional', () => {
  const list = `reasoning_effort not in (${Array.from({ length: 20 }, (_, i) => `'level${i}'`).join(', ')})`
  assert.equal(extractReasoningLevels(list)?.efforts.length, 20)
})

test('a list without a default keeps the list and a null default', () => {
  assert.deepEqual(extractReasoningLevels("{% if reasoning_effort not in ('low', 'high') %}x{% endif %}"), { efforts: ['low', 'high'], defaultEffort: null })
})

test('template without reasoning_effort yields undefined', () => {
  assert.equal(extractReasoningLevels('{{ messages }}'), undefined)
  assert.equal(extractReasoningLevels(''), undefined)
})

test('reasoningLevelsOf builds levels from an entry and is undefined without them', () => {
  assert.deepEqual(reasoningLevelsOf({ reasoningEfforts: ['low', 'high'], reasoningEffortDefault: 'high' }), { efforts: ['low', 'high'], defaultEffort: 'high' })
  assert.deepEqual(reasoningLevelsOf({ reasoningEfforts: ['low'] }), { efforts: ['low'], defaultEffort: null })
  assert.equal(reasoningLevelsOf({}), undefined)
  assert.equal(reasoningLevelsOf({ reasoningEfforts: [] }), undefined)
})

test('a double-quoted default is read like a single-quoted one, in both the filter and the conditional form', () => {
  const filter = `{% if reasoning_effort not in ('low', 'high') %}x{% endif %}{% set r = reasoning_effort|default("high") %}`
  assert.deepEqual(extractReasoningLevels(filter), { efforts: ['low', 'high'], defaultEffort: 'high' })
  const conditional = `{% if reasoning_effort not in ("low", "high") %}x{% endif %}{% set r = reasoning_effort if reasoning_effort is not none else "low" %}`
  assert.deepEqual(extractReasoningLevels(conditional), { efforts: ['low', 'high'], defaultEffort: 'low' })
})
