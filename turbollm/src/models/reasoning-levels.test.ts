import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractReasoningLevels, reasoningLevelsOf } from './reasoning-levels'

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

test('template mentioning reasoning_effort without a list falls back to the Qwen3.8 set', () => {
  assert.deepEqual(extractReasoningLevels('{{ reasoning_effort }}'), { efforts: ['xhigh', 'medium', 'low'], defaultEffort: 'xhigh' })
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
