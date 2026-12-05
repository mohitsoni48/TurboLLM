import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShellOption } from '../../lib/code-types'
import { CustomShellDialog } from './CustomShellDialog'

// The daemon's validate route does not exist yet in this branch, so the API is mocked at the fetch
// boundary: the real code-api client runs, only the network answer is canned.

const CUSTOM: ShellOption = { ref: 'custom:/opt/tools/bash', label: 'bash (/opt/tools/bash)', family: 'posix', os: 'Linux', detail: '/opt/tools/bash' }

function answerWith(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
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
  const props = { open: true, onClose: vi.fn(), onValidated: vi.fn() }
  render(<CustomShellDialog {...props} />)
  return props
}

async function submitPath(path: string) {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('Shell path'), path)
  await user.click(screen.getByRole('button', { name: 'Use this shell' }))
}

describe('CustomShellDialog', () => {
  it('asks the daemon to validate the path and hands back the shell it accepted', async () => {
    const fetchMock = answerWith(200, { ok: true, option: CUSTOM })
    const props = renderDialog()

    await submitPath('/opt/tools/bash')

    await waitFor(() => expect(props.onValidated).toHaveBeenCalledWith(CUSTOM))
    expect(props.onClose).toHaveBeenCalled()
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/v1/code/shells/validate')
    expect(JSON.parse(init.body as string)).toEqual({ path: '/opt/tools/bash' })
  })

  it('shows the daemon\'s refusal inline and stays open', async () => {
    answerWith(200, { ok: false, code: 'not_found', message: 'There is no file at /opt/tools/bash.' })
    const props = renderDialog()

    await submitPath('/opt/tools/bash')

    expect(await screen.findByText('There is no file at /opt/tools/bash.')).toBeInTheDocument()
    expect(props.onValidated).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('explains that custom shells are host-only when the daemon answers 403', async () => {
    answerWith(403, { error: { code: 'host_only', message: 'Forbidden.' } })
    const props = renderDialog()

    await submitPath('/opt/tools/bash')

    expect(await screen.findByText('Custom shells can only be chosen on the computer running TurboLLM.')).toBeInTheDocument()
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('cannot be submitted with an empty path', () => {
    answerWith(200, { ok: true, option: CUSTOM })
    renderDialog()
    expect(screen.getByRole('button', { name: 'Use this shell' })).toBeDisabled()
  })
})
