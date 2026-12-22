import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodeShellsResponse } from '../../lib/code-types'
import { ForkShellDialog } from './ForkShellDialog'

// The real code-api client runs; only the daemon's answers are canned at the fetch boundary.

const SHELLS: CodeShellsResponse = {
  shells: [
    { ref: 'auto', label: 'Automatic', family: 'auto', os: 'Windows' },
    { ref: 'git-bash', label: 'Git Bash', family: 'posix', os: 'Windows', detail: 'C:\\Program Files\\Git\\bin\\bash.exe' },
  ],
  default: 'auto',
  defaultAvailable: true,
  canUseCustom: false,
}

function startFakeDaemon(forkStatus: number, forkBody: unknown) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith('/api/v1/code/shells')) return json(200, SHELLS)
    return json(forkStatus, forkBody)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
  })
})

function renderDialog() {
  const props = { sessionId: 'sess-1', forkFrom: 'm1', goneShell: 'wsl:Arch', onClose: vi.fn(), onForked: vi.fn() }
  render(<ForkShellDialog {...props} />)
  return props
}

async function pickAndFork(label: string) {
  const user = userEvent.setup()
  const dialog = await screen.findByRole('dialog')
  within(dialog).getByRole('button', { name: 'Shell' }).focus()
  await user.keyboard('{Enter}')
  await user.click(await screen.findByRole('menuitem', { name: label }))
  await user.click(within(dialog).getByRole('button', { name: 'Fork' }))
}

describe('ForkShellDialog', () => {
  it('hands back the new session once the daemon forked it into the picked shell', async () => {
    const fetchMock = startFakeDaemon(201, { sessionId: 'sess-2', convId: 'conv-2' })
    const props = renderDialog()

    await pickAndFork('Git Bash')

    await waitFor(() => expect(props.onForked).toHaveBeenCalledWith('sess-2'))
    const forkCall = fetchMock.mock.calls.find(([url]) => url === '/api/v1/code/sessions/sess-1/fork') as unknown as [string, RequestInit]
    expect(JSON.parse(forkCall[1].body as string)).toEqual({ messageId: 'm1', shell: 'git-bash' })
  })

  it('shows the daemon\'s refusal as sent and stays open', async () => {
    startFakeDaemon(400, { error: { code: 'shell_unavailable', message: 'Git Bash vanished too (daemon text).' } })
    const props = renderDialog()

    await pickAndFork('Git Bash')

    expect(await screen.findByText('Git Bash vanished too (daemon text).')).toBeInTheDocument()
    expect(props.onForked).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('cannot fork into the shell that is gone', async () => {
    startFakeDaemon(201, { sessionId: 'sess-2', convId: 'conv-2' })
    renderDialog()

    const dialog = await screen.findByRole('dialog')

    expect(within(dialog).getByRole('button', { name: 'Fork' })).toBeDisabled()
    expect(within(dialog).getByText(/shell is no longer available/)).toBeInTheDocument()
  })
})
