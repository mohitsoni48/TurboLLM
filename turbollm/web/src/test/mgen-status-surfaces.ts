// The media generation status surfaces as a flow sees them, by test ID only (validation/test-ids.json): the header
// chip and its three parts, the status panel it opens, and the status block inside Settings > ComfyUI. Also the
// generation scenes the status flows run through (checks.md flow:mgen-status-*), as fake daemon changes.
import { act, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { expect } from 'vitest'
import type { FakeDaemon, GenerationScene } from './mgen-fake-daemon'

export const MODEL = 'qwen-7b'

/** One job rendering at `step` of `total` with `percent`, `queued` more behind it, the queue holding the GPU. */
export function rendering(step: number, total: number, percent: number, queued = 1): Partial<GenerationScene> {
  return {
    phase: 'running',
    hold_reason: 'queue',
    running: { id: 'j1', stage: 'rendering', step, total, percent },
    queued,
    model: MODEL,
  }
}

/** The swapped-out model loading again after the queue drained (queue phase reloading, no holder left). */
export const RELOADING: Partial<GenerationScene> = { phase: 'reloading', hold_reason: null, running: null, queued: 0, model: MODEL }

/** The ComfyUI gate node alone holds the GPU while the queue phase is idle. */
export const GATE_ONLY_HOLD: Partial<GenerationScene> = { phase: 'idle', hold_reason: 'gate_node', running: null, queued: 0, model: MODEL }

/** Nothing queued and the GPU not held. */
export const IDLE: Partial<GenerationScene> = { phase: 'idle', hold_reason: null, running: null, queued: 0, model: null }

export const chip = (): HTMLElement | null => screen.queryByTestId('mgen.status.chip')
export const panel = (): HTMLElement | null => screen.queryByTestId('mgen.status.panel')

/** The status block, which lives inside the Settings > ComfyUI section. */
export function block(): HTMLElement {
  return within(screen.getByTestId('settings.comfyui.section')).getByTestId('mgen.status.block')
}

/** The text of one test ID inside a surface, with runs of white space (including the no-break space of a locale's
 *  percent format) folded to one space. */
export function textIn(container: HTMLElement, testId: string): string {
  return normalised(within(container).getByTestId(testId).textContent ?? '')
}

export function normalised(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Sends a scene change from the daemon and lets the page take it in. */
export async function publish(daemon: FakeDaemon, change: Partial<GenerationScene>): Promise<void> {
  await act(async () => {
    daemon.apply(change)
  })
}

/** Waits until the page has opened its event stream to the daemon, so a published change can reach it. */
export async function waitForEventStream(daemon: FakeDaemon): Promise<void> {
  await waitFor(() => expect(daemon.openStreams()).toBeGreaterThan(0), { timeout: 5_000 })
}

/** Waits for the header chip to appear and returns it. */
export async function findChip(): Promise<HTMLElement> {
  return screen.findByTestId('mgen.status.chip', {}, { timeout: 3_000 })
}

/** Activates the header chip and returns the status panel it opens. */
export async function openPanel(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findChip())
  return screen.findByTestId('mgen.status.panel', {}, { timeout: 3_000 })
}
