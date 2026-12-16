import { describe, expect, it } from 'vitest'
import {
  displayedReasoningEffort, fitReasoningEffort, hasReasoningControl, reasoningControlOf, parseStoredReasoningEffort, reasoningLevelsOf,
  type ReasoningEffort, type ReasoningLevels,
} from './reasoning-levels'

const QWEN4: ReasoningLevels = { efforts: ['xhigh', 'high', 'low', 'off'], defaultEffort: 'high' }
const QWEN38: ReasoningLevels = { efforts: ['xhigh', 'medium', 'low'], defaultEffort: 'xhigh' }

// The daemon's case table (src/chat/reasoning-effort.test.ts), verbatim (ruling R2).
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
  { name: 'a default outside efforts is treated as absent: xhigh fits to medium and is sent', effort: 'xhigh', levels: { efforts: ['low', 'medium'], defaultEffort: 'xhigh' }, expected: 'medium' },
  { name: 'a default outside efforts is treated as absent: medium is sent', effort: 'medium', levels: { efforts: ['low', 'medium'], defaultEffort: 'high' }, expected: 'medium' },
  { name: 'no default: low is sent', effort: 'low', levels: { efforts: ['low', 'medium'], defaultEffort: null }, expected: 'low' },
  { name: 'ties go up: medium on low/high gives high', effort: 'medium', levels: { efforts: ['low', 'high'], defaultEffort: null }, expected: 'high' },
  { name: 'a single accepted level takes every effort', effort: 'xhigh', levels: { efforts: ['low'], defaultEffort: null }, expected: 'low' },
  { name: 'no rankable level (only off) sends nothing', effort: 'high', levels: { efforts: ['off'], defaultEffort: null }, expected: undefined },
]

describe('fitReasoningEffort', () => {
  for (const c of FIT_CASES) {
    it(c.name, () => expect(fitReasoningEffort(c.effort, c.levels)).toBe(c.expected))
  }
})

describe('reasoningLevelsOf', () => {
  it('is undefined for an entry with no levels, and for an empty list', () => {
    expect(reasoningLevelsOf({})).toBeUndefined()
    expect(reasoningLevelsOf({ reasoningEfforts: [] })).toBeUndefined()
  })
  it('builds the levels, a missing default being null', () => {
    expect(reasoningLevelsOf({ reasoningEfforts: ['low'] })).toEqual({ efforts: ['low'], defaultEffort: null })
    expect(reasoningLevelsOf({ reasoningEfforts: QWEN4.efforts, reasoningEffortDefault: 'high' })).toEqual(QWEN4)
  })
})

describe('hasReasoningControl', () => {
  it('is true for a local model with the old flag, or for any entry that advertises levels', () => {
    expect(hasReasoningControl({ reasoningEffort: true })).toBe(true)
    expect(hasReasoningControl({ reasoningEfforts: ['low', 'high'] })).toBe(true)
  })
  it('is false for no entry, a model with neither, and a remote model from an old host', () => {
    expect(hasReasoningControl(undefined)).toBe(false)
    expect(hasReasoningControl({ reasoningEffort: false })).toBe(false)
    expect(hasReasoningControl({})).toBe(false)
  })
})

describe('displayedReasoningEffort', () => {
  it('shows the stored value fitted to the levels, ignoring whether it is the default', () => {
    expect(displayedReasoningEffort('medium', QWEN4)).toBe('high')
    expect(displayedReasoningEffort('high', QWEN4)).toBe('high')
    expect(displayedReasoningEffort('low', QWEN4)).toBe('low')
    expect(displayedReasoningEffort('off', QWEN4)).toBe('off')
  })
  it('shows the model default when nothing is stored', () => {
    expect(displayedReasoningEffort(undefined, QWEN4)).toBe('high')
    expect(displayedReasoningEffort(undefined, QWEN38)).toBe('xhigh')
    expect(displayedReasoningEffort(undefined, { efforts: ['low', 'high'], defaultEffort: null })).toBe('high')
  })
  it('keeps the legacy resting position (xhigh) with no levels, and maps high up to it', () => {
    expect(displayedReasoningEffort(undefined, undefined)).toBe('xhigh')
    expect(displayedReasoningEffort('high', undefined)).toBe('xhigh')
    expect(displayedReasoningEffort('medium', undefined)).toBe('medium')
  })
})

describe('parseStoredReasoningEffort', () => {
  it('accepts the five values, now including high, and nothing else', () => {
    for (const v of ['off', 'low', 'medium', 'high', 'xhigh']) expect(parseStoredReasoningEffort(v)).toBe(v)
    for (const v of ['ultra', '', null, undefined]) expect(parseStoredReasoningEffort(v)).toBeUndefined()
  })
})

describe('reasoningControlOf', () => {
  it('a local entry shows the control, with its levels when it has them', () => {
    expect(reasoningControlOf({ reasoningEffort: true })).toEqual({ shown: true, levels: undefined })
    expect(reasoningControlOf({ reasoningEffort: true, reasoningEfforts: QWEN4.efforts, reasoningEffortDefault: 'high' })).toEqual({ shown: true, levels: QWEN4 })
    expect(reasoningControlOf({ reasoningEffort: false })).toEqual({ shown: false, levels: undefined })
    expect(reasoningControlOf(undefined)).toEqual({ shown: false, levels: undefined })
  })
  it('a linked host model shows the control when its levels were advertised, and only then', () => {
    expect(reasoningControlOf(undefined, QWEN4)).toEqual({ shown: true, levels: QWEN4 })
  })
})
