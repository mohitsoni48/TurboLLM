// GitHub #52 item 4: the launchpad's Shell picker. The REAL screen, with its heavy children and data
// hooks stubbed at their boundary like CodeHomeScreen.sessionName.test.tsx. The daemon routes for
// shells do not exist yet in this branch, so the network is mocked at the fetch boundary and the real
// API client runs.
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodeShellsResponse, ShellOption } from '../../lib/code-types'

const AUTO: ShellOption = { ref: 'auto', label: 'Automatic', family: 'auto', os: 'Windows' }
const GIT_BASH: ShellOption = { ref: 'git-bash', label: 'Git Bash', family: 'posix', os: 'Windows', detail: 'C:\\Program Files\\Git\\bin\\bash.exe' }
const WSL: ShellOption = { ref: 'wsl:Arch', label: 'WSL: Arch', family: 'wsl', os: 'Windows' }
const CUSTOM: ShellOption = { ref: 'custom:C:\\tools\\bash.exe', label: 'bash (C:\\tools\\bash.exe)', family: 'posix', os: 'Windows', detail: 'C:\\tools\\bash.exe' }

const DETECTED: CodeShellsResponse = { shells: [AUTO, GIT_BASH, WSL], default: 'auto', defaultAvailable: true, canUseCustom: true }

/** How the daemon answers the shell catalog request: normally, with a server error, or never. */
type CatalogAnswer = 'answer' | 'fail' | 'hang'

interface FakeDaemon { agent?: string; shells?: CodeShellsResponse; catalog?: CatalogAnswer }
interface SentRequest { url: string; method: string; body: Record<string, unknown> | undefined }

let sent: SentRequest[] = []

function startFakeDaemon({ agent = 'turbollm', shells = DETECTED, catalog = 'answer' }: FakeDaemon = {}) {
  sent = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    sent.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined })
    if (url === '/api/v1/settings') return json({ code: { defaultAgent: agent, defaultShell: shells.default } })
    if (url === '/api/v1/code/shells/validate') return json({ ok: true, option: CUSTOM })
    if (url.startsWith('/api/v1/code/shells')) return catalogResponse(catalog, shells)
    if (url === '/api/v1/code/sessions') return json({ sessionId: 's1', convId: 'c1' }, 201)
    return json({}, 204)
  }))
}

function catalogResponse(catalog: CatalogAnswer, shells: CodeShellsResponse): Promise<Response> | Response {
  if (catalog === 'hang') return new Promise<Response>(() => {})
  if (catalog === 'fail') return json({ error: { code: 'internal', message: 'Detection failed.' } }, 500)
  return json(shells)
}

function json(body: unknown, status = 200) {
  return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function createRequest(): SentRequest | undefined {
  return sent.find((r) => r.url === '/api/v1/code/sessions' && r.method === 'POST')
}

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
  })
  latestComposer = null
})

vi.mock('../../lib/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/queries')>()
  return {
    ...actual,
    useStatus: () => ({ data: { engine: { state: 'running' }, model: { key: 'qwen3-8b', name: 'Qwen3 8B' } } }),
    useModels: () => ({ data: { models: [] } }),
    useShowAllEngineModels: () => false,
    useModelActions: () => ({
      load: { mutate: vi.fn(), isPending: false },
      eject: { mutate: vi.fn(), isPending: false },
    }),
    useGitBranch: () => ({ data: undefined }),
  }
})

vi.mock('../../lib/link-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/link-queries')>()
  return { ...actual, useLinks: () => ({ data: [] }), useRemoteModels: () => ({ data: [] }) }
})

vi.mock('../../lib/code-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/code-queries')>()
  return { ...actual, useCodeStats: () => ({ data: undefined }) }
})

vi.mock('../../lib/useIsDesktop', () => ({ useIsDesktop: () => true }))
vi.mock('../chat/ConversationSidebar', () => ({ ConversationSidebar: () => null }))
vi.mock('../engines/FsBrowser', () => ({ FsBrowser: () => null }))
vi.mock('../models/ModelDetailDialog', () => ({ ModelDetailDialog: () => null }))
vi.mock('./CodeActivityHeatmap', () => ({ CodeActivityHeatmap: () => null }))

interface ComposerProps {
  onSubmit: () => void
  onValueChange: (value: string) => void
  repo: { onChoose: (path: string) => void }
}

let latestComposer: ComposerProps | null = null
vi.mock('./CodeComposer', () => ({
  CodeComposer: (props: ComposerProps) => {
    latestComposer = props
    return null
  },
}))

async function renderLaunchpad(daemon: FakeDaemon = {}) {
  startFakeDaemon(daemon)
  const { CodeHomeScreen } = await import('./CodeHomeScreen')
  render(<MemoryRouter><CodeHomeScreen /></MemoryRouter>)
  await waitFor(() => expect(latestComposer).not.toBeNull())
  act(() => {
    latestComposer!.repo.onChoose('/work/repo')
    latestComposer!.onValueChange('Fix the login bug')
  })
}

async function waitForShellsDetected() {
  await waitFor(() => expect(sent.some((r) => r.url === '/api/v1/code/shells')).toBe(true))
}

async function chooseFromShellMenu(label: string) {
  const user = userEvent.setup()
  screen.getByRole('button', { name: 'Shell' }).focus()
  await user.keyboard('{Enter}')
  await user.click(await screen.findByRole('menuitem', { name: label }))
}

async function submitAndReadCreate(): Promise<Record<string, unknown>> {
  act(() => { latestComposer!.onSubmit() })
  await waitFor(() => expect(createRequest()).toBeDefined())
  return createRequest()!.body!
}

describe('CodeHomeScreen — Shell picker', () => {
  it('lists the detected shells once the daemon answers', async () => {
    await renderLaunchpad()
    await waitForShellsDetected()

    await chooseFromShellMenu('WSL: Arch')

    expect(screen.getByRole('button', { name: 'Shell' })).toHaveTextContent('WSL: Arch')
  })

  it('starts the session in the chosen shell', async () => {
    await renderLaunchpad()
    await waitForShellsDetected()
    await chooseFromShellMenu('WSL: Arch')

    expect(await submitAndReadCreate()).toMatchObject({ shell: 'wsl:Arch', task: 'Fix the login bug' })
  })

  it('preselects the default shell when it is available', async () => {
    await renderLaunchpad({ shells: { ...DETECTED, default: 'git-bash' } })

    await waitFor(() => expect(screen.getByRole('button', { name: 'Shell' })).toHaveTextContent('Git Bash'))
    expect(await submitAndReadCreate()).toMatchObject({ shell: 'git-bash' })
  })

  it('warns and uses Automatic when the default shell was not found', async () => {
    await renderLaunchpad({ shells: { ...DETECTED, default: 'wsl:Gone', defaultAvailable: false } })

    expect(await screen.findByText('Your default shell (wsl:Gone) was not found. Using Automatic.')).toBeInTheDocument()
    expect(await submitAndReadCreate()).toMatchObject({ shell: 'auto' })
  })

  it('tells a remote device its custom default is the host\'s own, without showing the host\'s path', async () => {
    await renderLaunchpad({ shells: { ...DETECTED, default: 'custom:C:/tools/nu.exe', defaultAvailable: false, canUseCustom: false } })

    expect(await screen.findByText('Your default shell is a custom one that only the host computer can use. Using Automatic.')).toBeInTheDocument()
    expect(screen.queryByText(/nu\.exe/)).not.toBeInTheDocument()
    expect(await submitAndReadCreate()).toMatchObject({ shell: 'auto' })
  })

  it('starts the session in a custom shell the daemon validated', async () => {
    await renderLaunchpad()
    await waitForShellsDetected()
    await chooseFromShellMenu('Custom path…')

    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Shell path'), 'C:\\tools\\bash.exe')
    await user.click(screen.getByRole('button', { name: 'Use this shell' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Shell' })).toHaveTextContent(CUSTOM.label))
    expect(await submitAndReadCreate()).toMatchObject({ shell: CUSTOM.ref })
  })

  it('sends no shell when the catalog request failed, so the daemon applies the default', async () => {
    await renderLaunchpad({ shells: { ...DETECTED, default: 'wsl:Arch' }, catalog: 'fail' })
    await waitForShellsDetected()
    await screen.findByRole('button', { name: 'Shell' })

    expect(await submitAndReadCreate()).not.toHaveProperty('shell')
  })

  it('sends no shell when Start comes before the catalog answers', async () => {
    await renderLaunchpad({ shells: { ...DETECTED, default: 'wsl:Arch' }, catalog: 'hang' })
    await waitForShellsDetected()
    await screen.findByRole('button', { name: 'Shell' })

    expect(await submitAndReadCreate()).not.toHaveProperty('shell')
  })

  it('sends Automatic when the user picked it before the catalog answered', async () => {
    await renderLaunchpad({ shells: { ...DETECTED, default: 'wsl:Arch' }, catalog: 'hang' })
    await waitForShellsDetected()
    await chooseFromShellMenu('Automatic')

    expect(await submitAndReadCreate()).toMatchObject({ shell: 'auto' })
  })

  it('has no picker and sends no shell when new sessions launch another agent', async () => {
    await renderLaunchpad({ agent: 'claude' })
    await waitFor(() => expect(sent.some((r) => r.url === '/api/v1/settings')).toBe(true))

    const body = await submitAndReadCreate()

    expect(screen.queryByRole('button', { name: 'Shell' })).not.toBeInTheDocument()
    expect(body).not.toHaveProperty('shell')
  })
})
