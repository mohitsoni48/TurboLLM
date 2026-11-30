// The approval bar (GitHub #52): run_python shows its whole code and offers Allow once only, as every run asks first;
// other tools keep their four answers.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToolApprovalBar } from './ToolApprovalBar'

const respond = vi.fn(async () => {})
vi.mock('../../lib/chat-api', () => ({ respondToolApproval: (...a: unknown[]) => respond(...(a as [])) }))
vi.mock('../../lib/api', () => ({ track: () => {}, ApiError: class extends Error {} }))

beforeEach(() => respond.mockClear())

const code = 'import pandas as pd\ndf = pd.read_csv("sales.csv")\nprint(df.sales.sum())'

describe('ToolApprovalBar', () => {
  it('run_python: the whole code, and Deny or Allow once only', async () => {
    render(<ToolApprovalBar convId="c1" onResolved={() => {}} pending={{ id: 't1', name: 'run_python', args: { code }, status: 'awaiting_approval' }} />)
    expect(screen.getByText((_, el) => el?.tagName === 'PRE' && el.textContent === code)).toBeTruthy()
    expect(screen.getByText(/no network and no access to your files/)).toBeTruthy()
    expect(screen.queryByText('Allow for this chat')).toBeNull()
    expect(screen.queryByText('Always Allow')).toBeNull()
    await userEvent.click(screen.getByText('Allow once'))
    expect(respond).toHaveBeenCalledWith('c1', 't1', 'run_python', 'allow')
  })

  it('other tools keep Allow, Allow for this chat and Always Allow', () => {
    render(<ToolApprovalBar convId="c1" onResolved={() => {}} pending={{ id: 't2', name: 'fetch_url', args: { url: 'https://example.com' }, status: 'awaiting_approval' }} />)
    expect(screen.getByText('Allow')).toBeTruthy()
    expect(screen.getByText('Allow for this chat')).toBeTruthy()
    expect(screen.getByText('Always Allow')).toBeTruthy()
    expect(screen.queryByText('Allow once')).toBeNull()
  })

  it('run_python: long lines wrap, so every character is in view before Allow once (GitHub #52)', () => {
    render(<ToolApprovalBar convId="c1" onResolved={() => {}} pending={{ id: 't3', name: 'run_python', args: { code: `x = ${'1 + '.repeat(200)}1` }, status: 'awaiting_approval' }} />)
    const pre = screen.getByText((_, el) => el?.tagName === 'PRE')
    expect(pre.className).toContain('whitespace-pre-wrap')
    expect(pre.className).not.toMatch(/(^| )whitespace-pre( |$)/)
  })

  it('run_python: a hidden character is marked where it sits, counted in a warning, and kept in the code itself', () => {
    const tricky = 'access = "user" # ‮ ⁦ admin⁩ ⁦'
    render(<ToolApprovalBar convId="c1" onResolved={() => {}} pending={{ id: 't4', name: 'run_python', args: { code: tricky }, status: 'awaiting_approval' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('This contains 4 hidden characters')
    expect(screen.getByRole('img', { name: 'hidden character: right-to-left override, U+202E' })).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: /left-to-right isolate, U\+2066/ })).toHaveLength(2)
    // The marker is beside the character, never in its place: the text a user copies is the code that runs.
    const pre = screen.getByText((_, el) => el?.tagName === 'PRE')
    expect(pre.textContent?.replace(/⟨U\+[0-9A-F]{4,6}⟩/g, '')).toBe(tricky)
    // Each one is drawn inside a bidi isolate, so an override cannot reorder the code after it, or the next marker.
    for (const marker of screen.getAllByRole('img', { name: /^hidden character/ })) {
      expect(marker.parentElement?.style.unicodeBidi).toBe('isolate')
      expect(marker.getAttribute('dir')).toBe('ltr')
    }
  })

  it('another tool: a hidden character in what it would do is flagged too, not only in Python code', () => {
    render(<ToolApprovalBar convId="c1" onResolved={() => {}} pending={{ id: 't5', name: 'fetch_url', args: { url: 'https://example.com/​safe' }, status: 'awaiting_approval' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('This contains a hidden character')
    expect(screen.getByRole('img', { name: 'hidden character: zero width space, U+200B' })).toBeInTheDocument()
  })

  it('run_code: the whole JavaScript is shown, a hidden character past where a summary would stop is flagged, and no sandbox line', () => {
    const js = `${'let total = 0; '.repeat(10)}if (role !== "user‮") return 1`
    render(<ToolApprovalBar convId="c1" onResolved={() => {}} pending={{ id: 't7', name: 'run_code', args: { code: js }, status: 'awaiting_approval' }} />)
    const pre = screen.getByText((_, el) => el?.tagName === 'PRE')
    expect(pre.textContent?.replace(/⟨U\+[0-9A-F]{4,6}⟩/g, '')).toBe(js)
    expect(screen.getByRole('alert')).toHaveTextContent('This contains a hidden character')
    expect(screen.getByText('Run JavaScript (1 line)')).toBeInTheDocument()
    expect(screen.queryByText(/Runs in a sandbox/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Always Allow' })).toBeInTheDocument()
  })

  it('says nothing about hidden characters when there are none', () => {
    render(<ToolApprovalBar convId="c1" onResolved={() => {}} pending={{ id: 't6', name: 'run_python', args: { code }, status: 'awaiting_approval' }} />)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
