// The fake daemon of the media generation web tests (mgen-fake-daemon.ts) extended with media-generation/workflows'
// routes and events (plan section 6): the capabilities read, the writes under /api/v1/media-generation/workflows, and
// the `mgwf.capabilities` and `mgwf.download` events on the one event stream, `mgwf.capabilities { change: 'snapshot' }`
// sent right after the parent's `mgen.snapshot` on every stream open. It records every workflow request, including the
// file a multipart import carries, and answers nothing from a real host. A credential without config write gets 403
// naming `config:write` on every write, the recheck and the edit read (MGWF-C-070, SF-35). The capabilities read can be
// held unanswered or answered with a failure (`capabilitiesRead`), and then no snapshot rides on the event stream
// either, as on a forwarding device whose link is down (SB-14, SB-15).
import { fakeDaemonTable, PAGE_ORIGIN } from './fake-daemon-table'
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

/** How the capabilities read answers: from the current read, held unanswered until changed, or with a failure. */
export type CapabilitiesRead = 'live' | 'held' | Answer

export interface WorkflowDaemonOptions extends FakeDaemonOptions {
  capabilities?: WorkflowCapabilities
  /** Default `live`. */
  capabilitiesRead?: CapabilitiesRead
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
  /** Changes how the capabilities read answers; a held read is answered as the new mode says. */
  setCapabilitiesRead(read: CapabilitiesRead): void
  /** Scripts the answer of one route from now on. */
  answer(route: string, answer: Answer | ((request: WorkflowRequest) => Answer)): void
}

const BASE = '/api/v1/media-generation/workflows'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function refusal(status: number, code: string, extra: Record<string, unknown> = {}): Response {
  return json(status, { error: { code, category: code, message: code, reason: code, ...extra } })
}

const mayRead = (credential: Credential) => credential !== 'remote_without_media'
const mayWrite = (credential: Credential) => credential === 'owner'

/** Installs the fake daemon with the workflow routes on the route table's workflows layer. `uninstall()` after the test. */
export function installWorkflowDaemon(options: WorkflowDaemonOptions = {}): WorkflowDaemon {
  const credential = options.credential ?? 'owner'
  const parent = installFakeDaemon(options)
  const table = fakeDaemonTable()
  const state = { capabilities: options.capabilities ?? freshCapabilities() }
  const answers = new Map(Object.entries(options.answers ?? {}))
  const workflowRequests: WorkflowRequest[] = []
  const read = { mode: options.capabilitiesRead ?? ('live' as CapabilitiesRead), released: () => {}, change: Promise.resolve() }
  const holdReads = () => {
    read.change = new Promise((resolve) => {
      read.released = resolve
    })
  }
  if (read.mode === 'held') holdReads()

  const sendSnapshot = () => {
    if (read.mode === 'live') parent.emit('mgwf.capabilities', { change: 'snapshot', capabilities: state.capabilities })
  }

  const answerRead = async (): Promise<Response> => {
    while (read.mode === 'held') await read.change
    if (read.mode !== 'live') return json(read.mode.status, read.mode.body)
    return mayRead(credential) ? json(200, state.capabilities) : refusal(403, 'permission_denied', { capability: 'media:generate' })
  }

  const route = (request: WorkflowRequest): Response | Promise<Response> => {
    const sub = request.path.slice(BASE.length)
    if (request.method === 'GET' && sub === '/capabilities') return answerRead()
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

  table.route('workflows', async (request, next) => {
    const { method, url } = request
    if (url.origin === PAGE_ORIGIN && url.pathname.startsWith(BASE)) {
      const sent = await recorded(method, url.pathname, request.body)
      workflowRequests.push(sent)
      return route(sent)
    }
    if (url.pathname !== '/api/v1/events') return null
    const response = await next()
    if (response?.ok) queueMicrotask(sendSnapshot)
    return response
  })

  return Object.assign(parent, {
    workflowRequests,
    get capabilities() {
      return state.capabilities
    },
    publishCapabilities(capabilities: WorkflowCapabilities, change = 'workflows') {
      state.capabilities = capabilities
      parent.emit('mgwf.capabilities', { change, capabilities })
    },
    setCapabilitiesRead(next: CapabilitiesRead) {
      const wasHeld = read.mode === 'held'
      read.mode = next
      if (next === 'held' && !wasHeld) holdReads()
      if (next !== 'held' && wasHeld) read.released()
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
  return { method, path, body: body === '' ? null : (body ?? null), file: null }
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
