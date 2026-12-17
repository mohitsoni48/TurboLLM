import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { ReasoningEffortSelect, type ReasoningEffort } from './ReasoningEffortSelect'
import type { ReasoningLevels } from '../lib/reasoning-levels'

const QWEN4: ReasoningLevels = { efforts: ['xhigh', 'high', 'low', 'off'], defaultEffort: 'high' }
const QWEN38: ReasoningLevels = { efforts: ['xhigh', 'medium', 'low'], defaultEffort: 'xhigh' }

const trigger = () => screen.getByRole('button', { name: 'Reasoning effort' })

async function open(value: ReasoningEffort | undefined, levels?: ReasoningLevels) {
  render(<ReasoningEffortSelect value={value} onChange={() => {}} levels={levels} />)
  await userEvent.click(trigger())
}

/** The stop labels under the slider, in order. */
const stopLabels = () => [...document.querySelectorAll('.text-faint span')].map((s) => s.textContent)

beforeEach(() => localStorage.clear())

describe('ReasoningEffortSelect levels', () => {
  it('qwen4 levels show Off/Low/High/xhigh and no Medium', async () => {
    await open('xhigh', QWEN4)
    expect(stopLabels()).toEqual(['Off', 'Low', 'High', 'xhigh'])
  })

  it('qwen3.8 levels unchanged', async () => {
    await open('xhigh', QWEN38)
    expect(stopLabels()).toEqual(['Off', 'Low', 'Medium', 'xhigh'])
  })

  it('no levels keeps the Qwen3.8 stops', async () => {
    await open('xhigh')
    expect(stopLabels()).toEqual(['Off', 'Low', 'Medium', 'xhigh'])
  })

  it('stored medium displays as High on qwen4 and storage is unchanged', () => {
    localStorage.setItem('tllm.reasoningEffort.default', 'medium')
    const { rerender } = render(<ReasoningEffortSelect value="medium" onChange={() => {}} levels={QWEN4} />)
    expect(trigger().title).toContain('High')
    expect(localStorage.getItem('tllm.reasoningEffort.default')).toBe('medium')

    // A model switch: the same stored value reads as itself again on Qwen3.8.
    rerender(<ReasoningEffortSelect value="medium" onChange={() => {}} levels={QWEN38} />)
    expect(trigger().title).toContain('Medium')
    expect(localStorage.getItem('tllm.reasoningEffort.default')).toBe('medium')
  })

  it('default selection follows the template default', () => {
    const { rerender } = render(<ReasoningEffortSelect value={undefined} onChange={() => {}} levels={QWEN4} />)
    expect(trigger().title).toContain('High')
    rerender(<ReasoningEffortSelect value={undefined} onChange={() => {}} levels={QWEN38} />)
    expect(trigger().title).toContain('xhigh')
  })

  it('moving the slider reports the level at that stop', async () => {
    const picked: ReasoningEffort[] = []
    render(<ReasoningEffortSelect value="xhigh" onChange={(v) => picked.push(v)} levels={QWEN4} />)
    await userEvent.click(trigger())
    fireEvent.change(screen.getAllByRole('slider')[0]!, { target: { value: '2' } })
    expect(picked).toEqual(['high'])
  })
})
