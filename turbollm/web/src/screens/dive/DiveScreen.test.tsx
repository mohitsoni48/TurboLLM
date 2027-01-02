import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiveState } from '../../lib/dive-queries'
import { DiveScreen } from './DiveScreen'
import { shortcutFrom, shortcutShown, stepText } from './words'

const ON: DiveState = {
  enabled: true, running: true, problem: null, shortcutProblem: null, working: false,
  settings: { shortcut: 'Ctrl+Shift+Space', mode: 'show_me', do_it_agreed: false, pace: 'balanced' },
}
const server = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, asked: [] as [string, unknown][] }))
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>()
  return {
    ...actual,
    request: async (path: string, init?: { method?: string; json?: unknown }) => {
      if (init?.method) server.asked.push([`${init.method} ${path}`, init.json])
      const a = server.answers[path]
      if (a instanceof Error) throw a
      return a ?? { ok: true }
    },
  }
})
const save = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }))
vi.mock('../../lib/queries', () => ({ useSettings: () => ({ save }) }))

function show(state: DiveState | Error, more: { model?: unknown; steps?: unknown[] } = {}) {
  server.answers = { '/api/v1/dive': state, '/api/v1/dive/model': { model: more.model ?? null }, '/api/v1/dive/history': { steps: more.steps ?? [] } }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><DiveScreen /></MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => { server.asked = []; save.mutate.mockClear() })

describe('DiveScreen', () => {
  it('explains itself while it is off, and turns on with one click', async () => {
    show({ ...ON, enabled: false, running: false, settings: null })
    expect(await screen.findByText(/Pictures of your screen are never saved/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Turn on Turbo Dive' }))
    expect(save.mutate).toHaveBeenCalledWith({ experimental: { dive: true } }, expect.anything())
  })

  it('names the shortcut and the model, and opens the bar', async () => {
    show(ON, { model: { name: 'Qwen 9B', sees: true } })
    expect(await screen.findByText('Ctrl + Shift + Space', { selector: 'kbd' })).toBeTruthy()
    expect(await screen.findByText(/It uses Qwen 9B/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Load a model' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Open the bar' }))
    expect(server.asked).toEqual([['POST /api/v1/dive/do', { do: 'open' }]])
  })

  it('points to the models when none is loaded', async () => {
    show(ON)
    expect((await screen.findByRole('link', { name: 'Load a model' })).getAttribute('href')).toBe('/models')
  })

  it('changes the mode, the speed and the shortcut', async () => {
    show(ON)
    await userEvent.click(await screen.findByRole('radio', { name: 'Do it' }))
    await userEvent.click(screen.getByRole('radio', { name: 'Fast' }))
    const keys = screen.getByRole('button', { name: /Shortcut:/ })
    await userEvent.click(keys)
    fireEvent.keyDown(window, { code: 'ControlLeft', key: 'Control', ctrlKey: true })
    expect(keys.textContent).toBe('Press the new keys…')
    fireEvent.keyDown(window, { code: 'KeyD', key: 'd', ctrlKey: true, altKey: true })
    await waitFor(() => expect(server.asked).toHaveLength(3))
    expect(server.asked.map(([, json]) => json)).toEqual([{ do: 'mode', mode: 'do_it' }, { do: 'pace', pace: 'fast' }, { do: 'shortcut', keys: 'Ctrl+Alt+D' }])
    // Escape changes nothing.
    await userEvent.click(keys)
    fireEvent.keyDown(window, { code: 'Escape', key: 'Escape' })
    expect(keys.textContent).toBe('Ctrl + Shift + Space')
    expect(server.asked).toHaveLength(3)
  })

  it('says why it stopped and starts it again', async () => {
    show({ ...ON, running: false, settings: null, problem: 'Turbo Dive ended by itself (code 3).' })
    expect((await screen.findByRole('alert')).textContent).toContain('ended by itself')
    expect(screen.queryByRole('button', { name: 'Open the bar' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Start again' }))
    expect(server.asked[0][0]).toBe('POST /api/v1/dive/start')
  })

  it('offers nothing to press before the program has answered', async () => {
    show({ ...ON, settings: null })
    expect(await screen.findByText('Starting…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open the bar' })).toBeNull()
  })

  it('says when another program has the shortcut', async () => {
    show({ ...ON, shortcutProblem: 'Ctrl+Shift+Space does not work, because another program uses it.' })
    expect((await screen.findByRole('alert')).textContent).toContain('another program uses it')
  })

  it('lists what it did and clears it', async () => {
    show(ON, { steps: [{ at: 1_766_900_000, mode: 'do_it', action: 'click', target: 'Save', window: 'Notes', result: 'the window changed' }] })
    const list = await screen.findByRole('list')
    expect(within(list).getByText('Click “Save”')).toBeTruthy()
    expect(within(list).getByText('Notes: the window changed')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(server.asked).toEqual([['DELETE /api/v1/dive/history', undefined]])
  })

  it('says so on another computer', async () => {
    const { ApiError } = await import('../../lib/api')
    show(Object.assign(new ApiError('forbidden', 'Turbo Dive can only be used on the computer it controls.', 403)))
    expect(await screen.findByText('Turbo Dive can only be used on the computer it controls.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('its words', () => {
  const k = (code: string, held: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) => shortcutFrom({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...held })
  it('names a shortcut as the program does', () => {
    expect(k('Space', { ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+Space')
    expect(k('Digit7', { altKey: true })).toBe('Alt+7')
    expect(k('F9')).toBe('F9')
    expect(k('ShiftLeft', { shiftKey: true })).toBeNull()
    expect(k('Enter', { ctrlKey: true })).toBeNull()
    expect(shortcutShown('Super+K')).toBe('Windows + K')
  })
  it('says what was done', () => {
    const step = { at: 0, mode: 'do_it', target: null, window: '', result: '' } as const
    expect(stepText({ ...step, action: 'scroll' })).toBe('Scroll')
    expect(stepText({ ...step, action: 'open_app', target: 'Notepad' })).toBe('Open “Notepad”')
    expect(stepText({ ...step, action: 'open_app' })).toBe('Open a program')
    expect(stepText({ ...step, action: 'new_thing' })).toBe('new_thing')
  })
})
