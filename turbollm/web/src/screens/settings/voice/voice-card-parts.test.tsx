import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { VoiceStatus } from '@contract/voice'
import { CheckRow, Percent, ProgressBar, SelectRow, isAppServer, sttSetUpPath } from './voice-card-parts'

describe('CheckRow', () => {
  it('reports the new checked state, with its title as the checkbox name', async () => {
    const onChange = vi.fn()
    render(<CheckRow title="Send as soon as I finish" description="Skips the look." checked={false} onChange={onChange} />)
    await userEvent.click(screen.getByRole('checkbox', { name: /Send as soon as I finish/ }))
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('shows a note under the description when given one', () => {
    render(<CheckRow title="T" description="D" note="Always on in a voice conversation" checked onChange={() => {}} />)
    expect(screen.getByText('Always on in a voice conversation')).toBeTruthy()
  })
})

describe('SelectRow', () => {
  it('shows its label and hint', () => {
    render(<SelectRow label="Language" hint="The language you speak."><select aria-label="L" /></SelectRow>)
    expect(screen.getByText('Language')).toBeTruthy()
    expect(screen.getByText('The language you speak.')).toBeTruthy()
  })

  it('shows a note under the hint when given one', () => {
    render(<SelectRow label="L" hint="H" note="In a voice conversation: Convert it to text"><select aria-label="L" /></SelectRow>)
    expect(screen.getByText('In a voice conversation: Convert it to text')).toBeTruthy()
  })
})

describe('isAppServer', () => {
  const server = { source: null, version: '', installable: false, hint: null, customMissing: false, gpu: false, gpuError: null, installing: null, installError: null, gpuBuild: { state: 'none' as const, backend: null, sizeBytes: null, installing: null, installError: null } }

  it('is the app\'s own server when it is bundled or the app says it ships none', () => {
    expect(isAppServer({ ...server, source: 'bundled' })).toBe(true)
    expect(isAppServer({ ...server, hint: 'android' })).toBe(true)
    expect(isAppServer({ ...server, source: 'managed' })).toBe(false)
    expect(isAppServer({ ...server, hint: 'homebrew' })).toBe(false)
  })
})

describe('sttSetUpPath', () => {
  const server: VoiceStatus['stt']['server'] = { source: null, version: '', installable: false, hint: null, customMissing: false, gpu: false, gpuError: null, installing: null, installError: null, gpuBuild: { state: 'none', backend: null, sizeBytes: null, installing: null, installError: null } }

  it.each<[string, Partial<VoiceStatus['stt']['server']>, 'server' | 'model' | null]>([
    ['a server is there: a model is chosen in Speech recognition', { source: 'managed' }, 'model'],
    ['the app\'s own server is there', { source: 'bundled' }, 'model'],
    ['no server, one can be installed', { installable: true }, 'server'],
    ['no server, Homebrew has it', { hint: 'homebrew' }, 'server'],
    ['no server, it has to be built', { hint: 'build' }, 'server'],
    ['no server at the custom path set', { customMissing: true }, 'server'],
    ['the Android app built without speech-to-text', { hint: 'android' }, null],
  ])('%s', (_case, o, path) => {
    expect(sttSetUpPath({ ...server, ...o })).toBe(path)
  })
})

describe('progress', () => {
  it('fills the bar to the fraction done, and full width while the size is unknown', () => {
    const { container, rerender } = render(<ProgressBar pct={0.42} />)
    const fill = () => container.firstElementChild?.firstElementChild as HTMLElement
    expect(fill().style.width).toBe('42%')
    rerender(<ProgressBar pct={-1} />)
    expect(fill().style.width).toBe('100%')
  })

  it('prints a percentage only when the size is known', () => {
    const { container, rerender } = render(<Percent progress={{ phase: 'downloading', pct: 0.5 }} />)
    expect(container.textContent).toBe('50%')
    rerender(<Percent progress={{ phase: 'extracting', pct: -1 }} />)
    expect(container.textContent).toBe('')
  })
})
