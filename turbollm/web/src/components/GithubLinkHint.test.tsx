import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { GithubLinkHint } from './GithubLinkHint'

const { trackSpy, useTokenUsage } = vi.hoisted(() => ({ trackSpy: vi.fn(), useTokenUsage: vi.fn() }))
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  track: trackSpy,
}))
vi.mock('../lib/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/queries')>()),
  useTokenUsage,
}))

const chattedOn = (activeDays: number) => useTokenUsage.mockReturnValue({ data: { activeDays } })
const link = () => screen.queryByRole('link', { name: 'on GitHub' })

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
  })
  trackSpy.mockClear()
  useTokenUsage.mockReset()
})

it('stays hidden until the third day of chatting', () => {
  chattedOn(2)
  render(<GithubLinkHint />)
  expect(link()).toBeNull()
})

it('links to the repo on the third day, and only the first time', () => {
  chattedOn(3)
  const first = render(<GithubLinkHint />)
  expect(link()).toHaveAttribute('href', 'https://github.com/mohitsoni48/TurboLLM')
  first.unmount()

  render(<GithubLinkHint />)
  expect(link()).toBeNull()
  expect(useTokenUsage).toHaveBeenLastCalledWith('all', false)
})

it('goes away when closed', async () => {
  chattedOn(5)
  render(<GithubLinkHint />)
  await userEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(link()).toBeNull()
  expect(trackSpy).toHaveBeenCalledWith('chat', 'dismiss_github_link')
})

it('never shows when the browser cannot remember that it was shown', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => {} })
  chattedOn(9)
  render(<GithubLinkHint />)
  expect(link()).toBeNull()
})
