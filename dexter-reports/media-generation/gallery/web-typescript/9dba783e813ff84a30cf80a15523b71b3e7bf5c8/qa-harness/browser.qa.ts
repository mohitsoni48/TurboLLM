// QA harness (not a product test) for the browser measures of media-generation/gallery web-typescript:
// MGGL-C-003.4 (measure:mggl-first-tiles), MGGL-W-002.2 (measure:mggl-web-download-page-memory) and MGGL-W-003.2
// (measure:mggl-web-import-upload). The candidate's web UI is a production `vite build` (QA_DIST) served by a small
// static server that streams /api, /v1 and /healthz to an in-process test daemon (dev build under tsx, core stub).
// The browser is the installed Google Chrome driven by Playwright, headless, one fresh profile per run (cache cleared).
// Page memory is the resident size of the profile's renderer processes (ps), sampled; the JS heap is reported beside.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, createReadStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { extname, join } from 'node:path'
import { test } from 'node:test'
import { chromium, type BrowserContext, type Page } from '/Users/manish/Documents/TurboLLM/turbollm/web/node_modules/playwright/index.mjs'
import { bootMediaDaemon, type MediaDaemon } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/media-daemon'
import { ChatFixture } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/store-fixture'
import { TestBackend } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/test-backend'
import { registerStreamed } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/store-upload'
import { seededPng } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/gallery/test/test-support/gallery-fixtures'
import { registration } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/gallery/test/test-support/gallery-world'
import { conversationIds } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/gallery/test/test-support/import-harness'

const DIST = process.env.QA_DIST ?? ''
const LARGE = process.env.QA_LARGE ?? ''
const OUT = process.env.QA_OUT ?? ''
const PROFILES = process.env.QA_PROFILES ?? ''
const ONLY = (process.env.QA_ONLY ?? '').split(',').filter(Boolean)
const EXPECTED = JSON.parse(readFileSync(join(LARGE, 'expected.json'), 'utf8'))
const FIRST_TILES_MS = 2000
const PAGE_LIMIT = 50 * 1024 * 1024

function record(criterion: string, data: Record<string, unknown>): void {
  appendFileSync(OUT, `${JSON.stringify({ criterion, at: new Date().toISOString(), ...data })}\n`)
}
const want = (id: string) => ONLY.length === 0 || ONLY.includes(id)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---- daemon and static server -------------------------------------------------------------------------------------

async function bootDaemon(): Promise<MediaDaemon> {
  return bootMediaDaemon({
    backends: { test: new TestBackend() },
    configure: (c) => {
      ;(c as unknown as { onboarding: unknown }).onboarding = { status: 'completed', profile: null, completedAt: Date.now(), everLoadedModel: true }
    },
  })
}

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm', '.ico': 'image/x-icon' }

function serve(daemonOrigin: string): Promise<{ server: Server; origin: string }> {
  const target = new URL(daemonOrigin)
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/api') || url.startsWith('/v1') || url.startsWith('/healthz')) {
      const up = request({ host: target.hostname, port: target.port, method: req.method, path: url, headers: { ...req.headers, host: target.host } }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers)
        r.pipe(res)
      })
      up.on('error', () => res.destroy())
      req.pipe(up)
      return
    }
    const path = join(DIST, decodeURIComponent(url.split('?')[0]))
    const file = existsSync(path) && statSync(path).isFile() ? path : join(DIST, 'index.html')
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    createReadStream(file).pipe(res)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const address = server.address() as { port: number }
    resolve({ server, origin: `http://127.0.0.1:${address.port}` })
  }))
}

// ---- browser and memory -------------------------------------------------------------------------------------------

async function freshBrowser(): Promise<{ context: BrowserContext; page: Page; profile: string; close: () => Promise<void> }> {
  const profile = mkdtempSync(join(PROFILES, 'p-'))
  const context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, acceptDownloads: true, viewport: { width: 1280, height: 800 } })
  const page = context.pages()[0] ?? (await context.newPage())
  return {
    context,
    page,
    profile,
    close: async () => {
      await context.close()
      rmSync(profile, { recursive: true, force: true })
    },
  }
}

/** Resident bytes of the renderer processes of the Chrome profile `profile`. */
function rendererRss(profile: string): number {
  const out = execFileSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  let kb = 0
  for (const line of out.split('\n')) {
    if (line.includes(profile) && line.includes('--type=renderer')) kb += Number(line.trim().split(/\s+/)[0]) || 0
  }
  return kb * 1024
}

class PageMemory {
  private timer: NodeJS.Timeout | null = null
  base = 0
  peak = 0
  heapBase = 0
  heapPeak = 0
  constructor(private readonly profile: string, private readonly page: Page, private readonly everyMs: number) {}
  async start(): Promise<void> {
    const cdp = await this.page.context().newCDPSession(this.page)
    await cdp.send('Performance.enable')
    const heap = async () => {
      const m = (await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }
      return m.metrics.find((x) => x.name === 'JSHeapUsedSize')?.value ?? 0
    }
    this.base = rendererRss(this.profile)
    this.peak = this.base
    this.heapBase = await heap()
    this.heapPeak = this.heapBase
    this.timer = setInterval(() => {
      this.peak = Math.max(this.peak, rendererRss(this.profile))
      heap().then((h) => (this.heapPeak = Math.max(this.heapPeak, h)), () => undefined)
    }, this.everyMs)
  }
  stop(): { rss_base: number; rss_peak: number; rss_growth: number; heap_base: number; heap_peak: number; heap_growth: number } {
    if (this.timer) clearInterval(this.timer)
    return { rss_base: this.base, rss_peak: this.peak, rss_growth: this.peak - this.base, heap_base: this.heapBase, heap_peak: this.heapPeak, heap_growth: this.heapPeak - this.heapBase }
  }
}

async function fileHash(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function mediaHash(origin: string, id: string): Promise<string> {
  const res = await fetch(`${origin}/api/v1/media/${encodeURIComponent(id)}/file`)
  const hash = createHash('sha256')
  for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) hash.update(c)
  return hash.digest('hex')
}

function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]
}

// ---- checks -------------------------------------------------------------------------------------------------------

test('QA MGGL-C-003.4 measure:mggl-first-tiles', { skip: !want('003.4'), timeout: 3_600_000 }, async (t) => {
  const daemon = await bootDaemon()
  t.after(() => daemon.stop())
  const { server, origin } = await serve(daemon.origin)
  t.after(() => server.close())
  const fixture = new ChatFixture(daemon, 'QA-MGGL-C-003.4')
  const chats = await Promise.all(['Fox studies', 'Trip ideas', 'Owl notes', 'Seed D'].map((title) => fixture.chat(title)))
  const ids: string[] = []
  const t0 = Date.parse('2026-11-01T00:00:00Z')
  for (let n = 0; n < 2000; n++) {
    const message = fixture.answer(chats[n % chats.length])
    const answer = await daemon.client.register({ bytes: seededPng(n + 1), filename: `s${n}.png`, declaredType: 'image/png' }, registration({ kind: 'chat', ...message }, { mode: 'text_to_image', prompt: `seed ${n}`, createdAt: t0 + n * 1000 }) as never)
    assert.ok(answer.status < 300, `seeding ${n}: ${answer.status}`)
    ids.push(answer.body.id)
  }
  const thumbs = join(daemon.dataDir, 'gallery', 'thumbnails')
  const clearThumbs = () => {
    if (existsSync(thumbs)) for (const name of readdirSync(thumbs)) rmSync(join(thumbs, name), { recursive: true, force: true })
  }
  const makeHalf = async () => {
    for (const [n, id] of ids.entries()) if (n % 2 === 0) await (await fetch(`${daemon.origin}/api/v1/media/${id}/thumbnail`)).arrayBuffer()
  }
  const makeFirstScreen = async () => {
    for (const id of ids.slice(-200)) await (await fetch(`${daemon.origin}/api/v1/media/${id}/thumbnail`)).arrayBuffer()
  }
  const runOnce = async () => {
    const b = await freshBrowser()
    try {
      await b.page.goto(`${origin}/workspace/media`, { waitUntil: 'commit' })
      const handle = await b.page.waitForFunction(
        () => {
          const grid = document.querySelector('[data-testid="mggl.grid"]')
          if (!grid) return null
          const tiles = [...grid.querySelectorAll('[data-testid="mggl.tile"]')].filter((el) => {
            const r = el.getBoundingClientRect()
            return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth
          })
          if (tiles.length === 0) return null
          const ready = tiles.every((tile) => {
            const img = tile.querySelector('img[data-testid="mggl.tile.thumb"]') as HTMLImageElement | null
            return img !== null && img.complete && img.naturalWidth > 0
          })
          return ready ? { ms: performance.now(), tiles: tiles.length } : null
        },
        undefined,
        { polling: 'raf', timeout: 60_000 },
      )
      return (await handle.jsonValue()) as { ms: number; tiles: number }
    } finally {
      await b.close()
    }
  }
  // Set 1: half the thumbnails made beforehand, and every first-screen thumbnail made (cache warm on the daemon).
  clearThumbs()
  await makeHalf()
  await makeFirstScreen()
  const warm: { ms: number; tiles: number }[] = []
  for (let run = 0; run < 10; run++) warm.push(await runOnce())
  // Set 2: thumbnails not yet made (the daemon's thumbnail cache emptied before each run), half the rest made again.
  const cold: { ms: number; tiles: number }[] = []
  for (let run = 0; run < 10; run++) {
    clearThumbs()
    cold.push(await runOnce())
  }
  const summary = (runs: { ms: number }[]) => ({ p50: percentile(runs.map((r) => r.ms), 50), p95: percentile(runs.map((r) => r.ms), 95) })
  const pass = summary(warm).p95 <= FIRST_TILES_MS && summary(cold).p95 <= FIRST_TILES_MS
  record('MGGL-C-003.4', { pass, limit_ms: FIRST_TILES_MS, items: ids.length, warm: { ...summary(warm), runs: warm }, not_yet_made: { ...summary(cold), runs: cold } })
  assert.ok(pass, JSON.stringify({ warm: summary(warm), cold: summary(cold) }))
})

test('QA MGGL-W-002.2 measure:mggl-web-download-page-memory', { skip: !want('W-002.2'), timeout: 3_600_000 }, async (t) => {
  const daemon = await bootDaemon()
  t.after(() => daemon.stop())
  const { server, origin } = await serve(daemon.origin)
  t.after(() => server.close())
  const fixture = new ChatFixture(daemon, 'QA-MGGL-W-002.2')
  const chat = await fixture.chat('Fox studies')
  const message = fixture.answer(chat)
  const reg = await registerStreamed(daemon.origin, join(LARGE, 'video-1gib.mp4'), 'video/mp4', registration({ kind: 'chat', ...message }, { mode: 'text_to_video', prompt: 'qa 1 GiB' }) as never)
  assert.ok(reg.status < 300, JSON.stringify(reg.body))
  const id = reg.body.id as string
  const runs: Record<string, unknown>[] = []
  for (let run = 1; run <= 3; run++) {
    const b = await freshBrowser()
    try {
      await b.page.goto(`${origin}/workspace/media/${id}`)
      await b.page.getByTestId('mggl.viewer.download').waitFor({ timeout: 60_000 })
      await sleep(1000)
      const mem = new PageMemory(b.profile, b.page, 100)
      await mem.start()
      const [download] = await Promise.all([b.page.waitForEvent('download', { timeout: 120_000 }), b.page.getByTestId('mggl.viewer.download').click()])
      const path = await download.path()
      const m = mem.stop()
      const sha = await fileHash(path)
      runs.push({ run, file_name: download.suggestedFilename(), bytes: statSync(path).size, sha256: sha, hash_equal: sha === EXPECTED['video-1gib.mp4'], ...m })
      await download.delete()
    } finally {
      await b.close()
    }
  }
  const pass = runs.every((r) => r.hash_equal === true && (r.rss_growth as number) < PAGE_LIMIT)
  record('MGGL-W-002.2', { pass, limit: PAGE_LIMIT, runs })
  assert.ok(pass, JSON.stringify(runs))
})

test('QA MGGL-W-003.2 measure:mggl-web-import-upload', { skip: !want('W-003.2'), timeout: 3_600_000 }, async (t) => {
  const daemon = await bootDaemon()
  t.after(() => daemon.stop())
  const { server, origin } = await serve(daemon.origin)
  t.after(() => server.close())
  const fixture = new ChatFixture(daemon, 'QA-MGGL-W-003.2')
  await fixture.chat('Existing chat')
  const file = join(LARGE, 'import-2gib.turbollm-chat.zip')
  const runs: Record<string, unknown>[] = []
  for (let run = 1; run <= 3; run++) {
    const before = new Set(conversationIds(daemon))
    const b = await freshBrowser()
    try {
      await b.page.goto(`${origin}/workspace/chat`)
      const input = b.page.getByTestId('chat.import.input')
      await input.waitFor({ state: 'attached', timeout: 60_000 })
      await sleep(1000)
      const mem = new PageMemory(b.profile, b.page, 500)
      await mem.start()
      const percents: string[] = []
      const reader = setInterval(() => {
        b.page.getByTestId('mggl.import.progress').textContent({ timeout: 100 }).then((text) => {
          if (text !== null && percents.at(-1) !== text) percents.push(text)
        }, () => undefined)
      }, 500)
      await input.setInputFiles(file)
      const deadline = Date.now() + 1_200_000
      let created: string | undefined
      while (Date.now() < deadline) {
        created = conversationIds(daemon).find((c) => !before.has(c))
        if (created) break
        await sleep(250)
      }
      await sleep(1500)
      clearInterval(reader)
      const m = mem.stop()
      const numbers = percents.map((p) => Number((p.match(/\d+/) ?? ['NaN'])[0]))
      const rising = numbers.every((n, i) => i === 0 || n >= numbers[i - 1])
      let sha: string | null = null
      if (created) {
        const listed = await fetch(`${daemon.origin}/api/v1/media-generation/gallery/items?chat=${created}`).then((r) => r.json() as Promise<{ items: { id: string }[] }>)
        if (listed.items.length === 1) sha = await mediaHash(daemon.origin, listed.items[0].id)
      }
      const expected = (EXPECTED['import-2gib'] as string | undefined) ?? null
      runs.push({ run, created, percents, distinct: new Set(numbers).size, last: numbers.at(-1), rising, sha256: sha, expected_sha256: expected, ...m })
    } finally {
      await b.close()
    }
  }
  record('MGGL-W-003.2', { limit: PAGE_LIMIT, runs })
})
