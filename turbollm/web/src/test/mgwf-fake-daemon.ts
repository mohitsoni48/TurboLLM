// The fake daemon of the media generation web tests (mgen-fake-daemon.ts) extended with media-generation/workflows'
// routes and events (plan section 6): the capabilities read, the writes under /api/v1/media-generation/workflows, and
// the `mgwf.capabilities` and `mgwf.download` events on the one event stream, `mgwf.capabilities { change: 'snapshot' }`
// sent right after the parent's `mgen.snapshot` on every stream open. It records every workflow request, including the
// file a multipart import carries, and answers nothing from a real host. A credential without config write gets 403
// naming `config:write` on every write, the recheck and the edit read (MGWF-C-070, SF-35).
import { vi } from 'vitest'
import { type Credential, type FakeDaemon, type FakeDaemonOptions, installFakeDaemon } from './mgen-fake-daemon'
import { freshCapabilities, type Mode, type WorkflowCapabilities } from './mgwf-spec'

export interface WorkflowRequest {
  method: string
  path: string
  /** A JSON body, or for a multipart body the file part's name and text. */
  body: unknown
  file: { name: string; text: string } | null
}

/** What a scripted route answers: a status and a JSON body. */
export interface Answer {
  status: number
  body: unknown
}

export interface WorkflowDaemonOptions extends FakeDaemonOptions {
  capabilities?: WorkflowCapabilities
  /** Scripted answers by `METHOD path` under /api/v1/media-generation/workflows (`POST /imports`). */
  answers?: Record<string, Answer | ((request: WorkflowRequest) => Answer)>
}

export interface WorkflowDaemon extends FakeDaemon {
  readonly workflowRequests: WorkflowRequest[]
  readonly capabilities: WorkflowCapabilities
  /** Replaces the read and sends `mgwf.capabilities { change, capabilities }` on every open stream. */
  publishCapabilities(capabilities: WorkflowCapabilities, change?: string): void
  /** Sends one `mgwf.download` event. */
  publishDownload(data: Record<string, unknown>): void
  /** Scripts the answer of one route from now on. */
  answer(route: string, answer: Answer | ((request: WorkflowRequest) => Answer)): void
}

const BASE = '/api/v1/media-generation/workflows'
const PAGE_ORIGIN = 'http://localhost:3000'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function refusal(status: number, code: string, extra: Record<string, unknown> = {}): Response {
  return json(status, { error: { code, category: code, message: code, reason: code, ...extra } })
}

const mayRead = (credential: Credential) => credential !== 'remote_without_media'
const mayWrite = (credential: Credential) => credential === 'owner'

/** Installs the fake daemon with the workflow routes as `fetch`. `uninstall()` after the test. */
export function installWorkflowDaemon(options: WorkflowDaemonOptions = {}): WorkflowDaemon {
  const credential = options.credential ?? 'owner'
  const parent = installFakeDaemon(options)
  const parentFetch = globalThis.fetch
  const state = { capabilities: options.capabilities ?? freshCapabilities() }
  const answers = new Map(Object.entries(options.answers ?? {}))
  const workflowRequests: WorkflowRequest[] = []

  const sendSnapshot = () => parent.emit('mgwf.capabilities', { change: 'snapshot', capabilities: state.capabilities })

  const route = (request: WorkflowRequest): Response => {
    const sub = request.path.slice(BASE.length)
    if (request.method === 'GET' && sub === '/capabilities') {
      return mayRead(credential) ? json(200, state.capabilities) : refusal(403, 'permission_denied', { capability: 'media:generate' })
    }
    if (!mayWrite(credential)) return refusal(403, 'permission_denied', { capability: 'config:write' })
    const scripted = answers.get(`${request.method} ${sub}`) ?? answers.get(`${request.method} ${sub.replace(/\/[^/]+$/, '/:id')}`)
    if (scripted) {
      const answer = typeof scripted === 'function' ? scripted(request) : scripted
      return json(answer.status, answer.body)
    }
    if (request.method === 'PUT' && sub.startsWith('/active/')) return chooseActive(sub.slice('/active/'.length) as Mode, request.body)
    if (request.method === 'POST' && sub === '/recheck') return json(202, {})
    return refusal(404, 'not_found')
  }

  const chooseActive = (mode: Mode, body: unknown): Response => {
    const workflowId = (body as { workflowId?: string } | null)?.workflowId
    const modeCapabilities = state.capabilities.modes[mode]
    if (!modeCapabilities?.workflows.some((w) => w.id === workflowId)) return refusal(400, 'mgwf.rule.workflow_unknown')
    state.capabilities = { ...state.capabilities, modes: { ...state.capabilities.modes, [mode]: { ...modeCapabilities, active: workflowId as string } } }
    queueMicrotask(() => parent.emit('mgwf.capabilities', { change: 'active', capabilities: state.capabilities }))
    return json(200, { active: workflowId })
  }

  const workflowFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, PAGE_ORIGIN)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (href.origin === PAGE_ORIGIN && href.pathname.startsWith(BASE)) {
      const request = await recorded(method, href.pathname, init?.body ?? (input instanceof Request ? await input.clone().text() : null))
      workflowRequests.push(request)
      parent.requests.push({ method, href: href.href, path: href.pathname, body: request.body })
      return route(request)
    }
    const response = await (parentFetch as typeof fetch)(input, init)
    if (href.pathname === '/api/v1/events' && response.ok) queueMicrotask(sendSnapshot)
    return response
  })
  vi.stubGlobal('fetch', workflowFetch)

  return Object.assign(parent, {
    workflowRequests,
    get capabilities() {
      return state.capabilities
    },
    publishCapabilities(capabilities: WorkflowCapabilities, change = 'workflows') {
      state.capabilities = capabilities
      parent.emit('mgwf.capabilities', { change, capabilities })
    },
    publishDownload(data: Record<string, unknown>) {
      parent.emit('mgwf.download', data)
    },
    answer(routeKey: string, answer: Answer | ((request: WorkflowRequest) => Answer)) {
      answers.set(routeKey, answer)
    },
  })
}

async function recorded(method: string, path: string, body: unknown): Promise<WorkflowRequest> {
  if (body instanceof FormData) {
    const part = [...body.values()].find((value): value is File => value instanceof File)
    return { method, path, body: null, file: part ? { name: part.name, text: await textOf(part) } : null }
  }
  if (typeof body === 'string' && body.length > 0) {
    try {
      return { method, path, body: JSON.parse(body), file: null }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      return { method, path, body, file: null }
    }
  }
  return { method, path, body: null, file: null }
}

/** jsdom 25 gives `File` no `text()`, so the upload is read the way jsdom supports. */
function textOf(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error(`could not read ${file.name}`))
    reader.readAsText(file)
  })
}
