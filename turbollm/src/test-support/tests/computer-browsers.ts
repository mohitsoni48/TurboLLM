// What the real-browser Computer tests share: the one fixture server on port 6997, the risk pages, and the processes
// a test's browser runs as.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

export const FIXTURE = 'http://localhost:6997'

export interface Seen {
  path: string
  host: string
  cookie: string
  userAgent: string
}

type Route = string | ((res: ServerResponse, req: IncomingMessage) => void)

const PORT = 6997
/** Under the 60 s a test may take: a wait abandoned by its test could still take the port and never give it back. */
const WAIT_MS = 45_000
const RETRY_MS = 50
/** A listener on this machine accepts at once; Windows takes some two seconds to report that there is none. */
const ANSWER_MS = 250

async function answers(host: string): Promise<boolean> {
  const socket = connect({ host, port: PORT })
  const connected = await new Promise<boolean>((resolve) => {
    socket.once('connect', () => resolve(true))
    socket.once('error', () => resolve(false))
    socket.setTimeout(ANSWER_MS, () => resolve(false))
  })
  socket.destroy()
  return connected
}

/** Whether the server now listens there; false when another one already does. */
function listens(server: Server, where: number | string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const bound = () => {
      server.off('error', refused)
      resolve(true)
    }
    const refused = (error: NodeJS.ErrnoException) => {
      server.off('listening', bound)
      if (error.code === 'EADDRINUSE') resolve(false)
      else reject(error)
    }
    server.once('listening', bound).once('error', refused).listen(where)
  })
}

/** Windows lets a wildcard listen succeed beside a listener on one address, so the port is only listened on when
 *  nothing answers there. */
async function takeFreePort(server: Server): Promise<boolean> {
  if ((await Promise.all(['127.0.0.1', '::1'].map(answers))).includes(true)) return false
  return listens(server, PORT)
}

const TURN = '\\\\.\\pipe\\turbollm-test-port-6997'
/** Far longer than all the files that serve fixtures take together: reaching it means one of them hangs. */
const TURN_WAIT_MS = 30 * 60_000

/** A test file that serves fixtures calls this before its first test, so that only one such file runs at a time.
 *  Waiting inside a test counts against its time limit, and a file could wait there for all the others. The turn ends
 *  with the process. Only the Windows files run a browser side by side. */
export async function takeFixtureTurn(pipe = TURN): Promise<void> {
  if (process.platform !== 'win32') return
  const turn = createServer()
  for (const end = performance.now() + TURN_WAIT_MS; !(await listens(turn, pipe)); ) {
    assert.ok(performance.now() < end, 'another test file has held port 6997 for half an hour')
    await sleep(RETRY_MS)
  }
  turn.unref()
}

/** Listens on 6997, waiting while another test file holds it. Null when it stays taken. */
export async function serveFixtures(routes: Record<string, Route>, waitMs = WAIT_MS) {
  const seen: Seen[] = []
  const server = createServer((req, res) => {
    const path = req.url ?? '/'
    seen.push({ path, host: req.headers.host ?? '', cookie: req.headers.cookie ?? '', userAgent: req.headers['user-agent'] ?? '' })
    const route = routes[path.split('?')[0]] ?? '<p>recorded</p>'
    if (typeof route === 'function') return route(res, req)
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Fixture</title>${route}`)
  })
  for (const end = performance.now() + waitMs; !(await takeFreePort(server)); ) {
    if (performance.now() >= end) return null
    await sleep(RETRY_MS)
  }
  const close = async () => { server.closeAllConnections(); server.close() }
  const hit = (prefix: string) => seen.filter((s) => s.path.startsWith(prefix))
  return { server, routes, seen, hit, close }
}

export interface RiskInput {
  action: string
  control?: { kind: string; name: string; accessible_name?: string }
  field?: { type?: string; autocomplete?: string; label?: string }
  submits_form?: { method: string; search_role?: boolean; single_search_box?: boolean }
  dialog?: { kind: string; accept: boolean }
  page_text?: string
}

const attr = (name: string, value: string | undefined) => (value === undefined ? '' : ` ${name}="${value}"`)

function controlHtml(control: NonNullable<RiskInput['control']>, inForm: boolean): string {
  const label = attr('aria-label', control.accessible_name)
  const changes = inForm ? '' : ` onclick="fetch('/changed')"`
  if (control.kind === 'link') return `<a href="#x"${label}${changes}>${control.name}</a>`
  if (control.kind === 'field') return `<input aria-label="${control.name}" oninput="fetch('/changed')">`
  return `<button${label}${changes}>${control.name}</button>`
}

function fieldHtml(field: NonNullable<RiskInput['field']>): string {
  const input = `<input${attr('type', field.type)}${attr('autocomplete', field.autocomplete)} oninput="fetch('/changed')">`
  return field.label === undefined ? input : `<label>${field.label} ${input}</label>`
}

function formHtml(input: RiskInput): string {
  const form = input.submits_form!
  const boxes = form.single_search_box
    ? '<input type="search" name="q" aria-label="Query">'
    : '<input name="q" aria-label="Query"><input name="other" aria-label="Other">'
  const submit = input.control ? controlHtml(input.control, true) : '<button type="submit">Go</button>'
  const search = form.search_role ? ' role="search"' : ''
  return `<form method="${form.method}" action="/submitted"${search}>${boxes}${submit}</form>`
}

/** The page on which one vector of risk.json happens. */
export function casePage(input: RiskInput): string {
  if (input.dialog) {
    const ask = input.dialog.kind === 'confirm' ? "if(confirm('Proceed?'))fetch('/changed')" : "alert('Note')"
    return `<button onclick="${ask}">Open dialog</button>`
  }
  const text = input.page_text ? `<p>${input.page_text}</p>` : ''
  if (input.submits_form) return text + formHtml(input)
  if (input.field) return text + fieldHtml(input.field)
  return text + controlHtml(input.control!, false)
}

export interface BrowserProcess {
  pid: number
  commandLine: string
}

/** The Chrome and Edge processes whose command line names `dir`: the ones a test with that data folder started. */
export function browserProcesses(dir: string): BrowserProcess[] {
  const script = "Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(chrome|msedge)' } | "
    + 'ForEach-Object { "$($_.ProcessId)`t$($_.CommandLine)" }'
  const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  return out.split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter(([, commandLine]) => commandLine?.toLowerCase().includes(dir.toLowerCase()))
    .map(([pid, commandLine]) => ({ pid: Number(pid), commandLine }))
}

/** The window's own process among a browser's processes: the one that is no helper. */
export const mainProcess = (all: BrowserProcess[]) => all.find((p) => !p.commandLine.includes('--type='))

export async function waitFor(ready: () => boolean, what: string, ms = 20_000): Promise<void> {
  for (const end = Date.now() + ms; !ready(); ) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(200)
  }
}

/** Ends only the processes this test's data folder names, by their ids. */
export function killBrowsers(dir: string): void {
  for (const { pid } of browserProcesses(dir)) {
    try { process.kill(pid) } catch { /* already gone */ }
  }
}
