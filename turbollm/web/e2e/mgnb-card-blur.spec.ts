import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, type Route, test } from '@playwright/test'

// golden:mgnb-card-blur (MGNB-C-003.6) and the pixel half of "Blurred" on the chat result card (checks.md pass rules), in
// a real browser: jsdom renders no CSS filter. The real app runs on the Vite dev server with every daemon request
// answered here by `page.route` (nothing reaches a daemon on :6996 or any other host): chat A holds one done image
// result whose stored file is the golden's source (480 x 270 landscape, 216 x 384 portrait), its record reads
// `nsfw_verdict: flagged`, and the media status says blur is on (`status.nsfw`, plan section 5.1). The capture of
// `mgnb.surface.card` is compared with goldens/<capture>.png by the golden's non-text colour check (mean CIEDE2000 at
// most 1.5, at most 0.5 % of pixels above 5) outside the edge masks and outside the bounds of `mgnb.overlay.label` and
// `mgnb.action.reveal`; each of those two must be centred on the media within 1 px.

const GOLDENS = join(import.meta.dirname, '..', '..', '..', 'specs', 'media-generation', 'nsfw-blur', 'validation', 'goldens')
const CHAT_ID = 'A'
const MEDIA_ID = 'golden-item'
const JOB_ID = 'job-golden'
const CREATED = '2026-12-22T10:00:00.000Z'

interface Box {
  x: number
  y: number
  w: number
  h: number
}

interface GoldenBounds {
  media: Box
  blur_sigma_px: number
  masks: (Box & { name: string })[]
  masked_elements: string[]
  centred: { elements: string[]; each_centre_x: number; group_centre_y: number; tolerance_px: number }
}

interface Rgba {
  width: number
  height: number
  data: number[]
}

const CAPTURES = ['card-flagged-landscape', 'card-flagged-portrait'] as const

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce' })

for (const capture of CAPTURES) {
  test(`MGNB-C-003.6 golden:mgnb-card-blur ${capture}: the flagged card renders the source blurred by value:mgnb.blur.strength of its shorter side, label and Show centred`, async ({ page }) => {
    const source = readFileSync(join(GOLDENS, `${capture}.source.png`))
    const golden = readFileSync(join(GOLDENS, `${capture}.png`))
    const bounds = JSON.parse(readFileSync(join(GOLDENS, `${capture}.bounds.json`), 'utf8')) as GoldenBounds
    await answerDaemon(page, { blur: true, source, width: bounds.media.w, height: bounds.media.h })
    await page.goto(`/workspace/chat/${CHAT_ID}`)

    const wrapper = page.locator(`[data-testid="mgnb.surface.card"][data-media-id="${MEDIA_ID}"]`)
    await expect(wrapper).toHaveAttribute('data-mgnb-blurred', 'true', { timeout: 15_000 })
    await expect(wrapper.getByTestId('mgnb.overlay.label')).toBeVisible()
    await expect(wrapper.getByTestId('mgnb.action.reveal')).toBeVisible()
    await page.waitForFunction((id) => {
      const image = document.querySelector(`[data-testid="mgnb.surface.card"][data-media-id="${id}"] img`) as HTMLImageElement | null
      return !!image && image.complete && image.naturalWidth > 0
    }, MEDIA_ID)

    const box = await wrapper.boundingBox()
    if (!box) throw new Error('mgnb.surface.card has no box')
    expect({ w: Math.round(box.width), h: Math.round(box.height) }, 'the media box is the source size').toEqual({ w: bounds.media.w, h: bounds.media.h })

    const masked: Box[] = [...bounds.masks]
    for (const id of bounds.masked_elements) {
      const part = await wrapper.getByTestId(id).boundingBox()
      if (!part) throw new Error(`${id} has no box`)
      masked.push({ x: part.x - box.x, y: part.y - box.y, w: part.width, h: part.height })
    }
    expectCentred(masked.slice(bounds.masks.length), bounds)

    const shot = await wrapper.screenshot({ animations: 'disabled' })
    const [captured, expected, stored] = await decode(page, [shot, golden, source])
    const verdict = colourCheck(captured, expected, masked)
    expect(verdict, `colour check of ${capture}`).toEqual({ ...verdict, passes: true })
    expect(createHash('sha256').update(Buffer.from(captured.data)).digest('hex'), 'the capture is not the stored pixels').not.toBe(createHash('sha256').update(Buffer.from(stored.data)).digest('hex'))
    expect(colourCheck(stored, expected, masked).passes, 'control: the unblurred source fails the same check').toBe(false)
  })
}

test('MGNB-C-003.5 MGNB-C-002.6 control: with the setting off the card shows the stored pixels, no overlay and no Show', async ({ page }) => {
  const source = readFileSync(join(GOLDENS, 'card-flagged-landscape.source.png'))
  await answerDaemon(page, { blur: false, source, width: 480, height: 270 })
  await page.goto(`/workspace/chat/${CHAT_ID}`)
  const wrapper = page.locator(`[data-testid="mgnb.surface.card"][data-media-id="${MEDIA_ID}"]`)
  await expect(wrapper).toHaveAttribute('data-mgnb-blurred', 'false', { timeout: 15_000 })
  await expect(wrapper.getByTestId('mgnb.overlay.label')).toHaveCount(0)
  await expect(wrapper.getByTestId('mgnb.action.reveal')).toHaveCount(0)
  await page.waitForFunction((id) => {
    const image = document.querySelector(`[data-testid="mgnb.surface.card"][data-media-id="${id}"] img`) as HTMLImageElement | null
    return !!image && image.complete && image.naturalWidth > 0
  }, MEDIA_ID)
  const [captured, stored] = await decode(page, [await wrapper.screenshot({ animations: 'disabled' }), source])
  expect(colourCheck(captured, stored, []).passes).toBe(true)
})

function expectCentred(parts: Box[], bounds: GoldenBounds): void {
  const { each_centre_x: centreX, group_centre_y: centreY, tolerance_px: tolerance } = bounds.centred
  for (const part of parts) expect(Math.abs(part.x + part.w / 2 - centreX), 'centred horizontally').toBeLessThanOrEqual(tolerance)
  const top = Math.min(...parts.map((part) => part.y))
  const bottom = Math.max(...parts.map((part) => part.y + part.h))
  expect(Math.abs((top + bottom) / 2 - centreY), 'label and Show centred vertically as a group').toBeLessThanOrEqual(tolerance)
}

/** Decodes PNGs to RGBA with the browser's own decoder, on a canvas of the image's natural size. */
async function decode(page: Page, pngs: Buffer[]): Promise<Rgba[]> {
  return page.evaluate(async (encoded) => {
    const out: { width: number; height: number; data: number[] }[] = []
    for (const base64 of encoded) {
      const image = new Image()
      image.src = `data:image/png;base64,${base64}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (!context) throw new Error('no 2d canvas')
      context.drawImage(image, 0, 0)
      out.push({ width: canvas.width, height: canvas.height, data: [...context.getImageData(0, 0, canvas.width, canvas.height).data] })
    }
    return out
  }, pngs.map((png) => png.toString('base64')))
}

/** The golden's non-text colour check over every pixel outside `masked`. */
function colourCheck(actual: Rgba, expected: Rgba, masked: Box[]): { sameSize: boolean; meanDeltaE: number; shareAbove5: number; passes: boolean } {
  const sameSize = actual.width === expected.width && actual.height === expected.height
  if (!sameSize) return { sameSize, meanDeltaE: Number.POSITIVE_INFINITY, shareAbove5: 1, passes: false }
  let sum = 0
  let counted = 0
  let above = 0
  for (let y = 0; y < actual.height; y++) {
    for (let x = 0; x < actual.width; x++) {
      if (masked.some((box) => x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h)) continue
      const index = (y * actual.width + x) * 4
      const difference = deltaE2000(lab(actual.data, index), lab(expected.data, index))
      sum += difference
      counted++
      if (difference > 5) above++
    }
  }
  const meanDeltaE = sum / counted
  const shareAbove5 = above / counted
  return { sameSize, meanDeltaE, shareAbove5, passes: meanDeltaE <= 1.5 && shareAbove5 <= 0.005 }
}

/** sRGB (D65) to CIE L*a*b*. */
function lab(data: number[], index: number): [number, number, number] {
  const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const [r, g, b] = [linear(data[index]), linear(data[index + 1]), linear(data[index + 2])]
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27) * t / 116 + 16 / 116)
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))]
}

/** CIEDE2000 colour difference. */
function deltaE2000([l1, a1, b1]: [number, number, number], [l2, a2, b2]: [number, number, number]): number {
  const rad = Math.PI / 180
  const c1 = Math.hypot(a1, b1)
  const c2 = Math.hypot(a2, b2)
  const cMean = (c1 + c2) / 2
  const g = 0.5 * (1 - Math.sqrt(cMean ** 7 / (cMean ** 7 + 25 ** 7)))
  const a1p = (1 + g) * a1
  const a2p = (1 + g) * a2
  const c1p = Math.hypot(a1p, b1)
  const c2p = Math.hypot(a2p, b2)
  const hue = (a: number, b: number) => (a === 0 && b === 0 ? 0 : (Math.atan2(b, a) / rad + 360) % 360)
  const h1p = hue(a1p, b1)
  const h2p = hue(a2p, b2)
  const dL = l2 - l1
  const dC = c2p - c1p
  let dh = 0
  if (c1p * c2p !== 0) dh = Math.abs(h2p - h1p) <= 180 ? h2p - h1p : h2p - h1p > 180 ? h2p - h1p - 360 : h2p - h1p + 360
  const dH = 2 * Math.sqrt(c1p * c2p) * Math.sin((dh / 2) * rad)
  const lMean = (l1 + l2) / 2
  const cpMean = (c1p + c2p) / 2
  let hMean = h1p + h2p
  if (c1p * c2p !== 0) hMean = Math.abs(h1p - h2p) <= 180 ? (h1p + h2p) / 2 : h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2
  const t = 1 - 0.17 * Math.cos((hMean - 30) * rad) + 0.24 * Math.cos(2 * hMean * rad) + 0.32 * Math.cos((3 * hMean + 6) * rad) - 0.2 * Math.cos((4 * hMean - 63) * rad)
  const sl = 1 + (0.015 * (lMean - 50) ** 2) / Math.sqrt(20 + (lMean - 50) ** 2)
  const sc = 1 + 0.045 * cpMean
  const sh = 1 + 0.015 * cpMean * t
  const rt = -2 * Math.sqrt(cpMean ** 7 / (cpMean ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((hMean - 275) / 25) ** 2)) * rad)
  return Math.sqrt((dL / sl) ** 2 + (dC / sc) ** 2 + (dH / sh) ** 2 + rt * (dC / sc) * (dH / sh))
}

interface DaemonScene {
  blur: boolean
  source: Buffer
  width: number
  height: number
}

/** Answers every daemon request of the page (`/api/**`, `/v1/**`, `/healthz`) from `scene`; anything else is a 404,
 *  so no request reaches a real daemon through the dev server's proxy. */
async function answerDaemon(page: Page, scene: DaemonScene): Promise<void> {
  const handler = (route: Route) => {
    const url = new URL(route.request().url())
    const answer = daemonAnswer(route.request().method(), url.pathname, scene)
    if (answer.body instanceof Buffer) return route.fulfill({ status: answer.status, contentType: answer.contentType, body: answer.body })
    if (typeof answer.body === 'string') return route.fulfill({ status: answer.status, contentType: answer.contentType, body: answer.body })
    return route.fulfill({ status: answer.status, json: answer.body })
  }
  await page.route('**/api/**', handler)
  await page.route('**/v1/**', handler)
  await page.route('**/healthz', handler)
}

function daemonAnswer(method: string, path: string, scene: DaemonScene): { status: number; body: unknown; contentType?: string } {
  const generation = generationStatus(scene.blur)
  if (path === '/api/v1/events') return { status: 200, contentType: 'text/event-stream', body: `event: mgen.snapshot\ndata: ${JSON.stringify({ status: generation, availability: { state: 'ready', modes: generation.modes }, queue: { phase: 'idle', hold_reason: null, queued: 0, running: null, model: null, jobs: [] }, jobs: [] })}\n\n` }
  if (path === '/api/v1/status') return { status: 200, body: { version: '1.0.0-test', engine: { id: 'llama', name: 'llama.cpp', state: 'running' }, model: { key: 'qwen3-8b', name: 'Qwen3 8B', ctx: 8192 }, bench: { running: false }, downloads: { active: 0 }, telemetryLevel: 'off', uptimeSec: 1, mediaGeneration: generation } }
  if (path === '/api/v1/settings') return { status: 200, body: { telemetryLevel: 'off', comfyui: { enabled: true, url: 'http://192.168.1.50:8188' }, mediaGeneration: { backend: 'comfyui', sharesGpu: null, linkId: null, blurNsfw: scene.blur }, experimental: {} } }
  if (path === '/api/v1/settings/network') return { status: 200, body: { lanBind: false, lanUrl: '', hasApiKey: true, requireApiKey: true, isHost: true } }
  if (path === '/api/v1/media-generation/status') return { status: 200, body: generation }
  if (path === '/api/v1/models') return { status: 200, body: { models: [{ key: 'qwen3-8b', name: 'Qwen3 8B', compatibleWithActiveEngine: true }], scanning: false, lastScanAt: '' } }
  if (path === '/api/v1/folders') return { status: 200, body: { folders: [] } }
  if (path === '/api/v1/skills') return { status: 200, body: [] }
  if (path === '/api/v1/conversations' && method === 'GET') return { status: 200, body: { conversations: [conversationRow()], nextCursor: null } }
  if (path === `/api/v1/conversations/${CHAT_ID}`) return { status: 200, body: { ...conversationRow(), messages: messages(scene) } }
  if (path === `/api/v1/conversations/${CHAT_ID}/stream`) return { status: 200, contentType: 'text/event-stream', body: '' }
  if (path === `/api/v1/media-generation/jobs/${JOB_ID}`) return { status: 200, body: { id: JOB_ID, state: 'done', stage: null, step: null, total: null, percent: 100, jobs_ahead: 0, preview: null, media_ids: [MEDIA_ID], end: { media_ids: [MEDIA_ID] } } }
  if (path === `/api/v1/media/${MEDIA_ID}`) return { status: 200, body: mediaRecord(scene) }
  if (path === `/api/v1/media/${MEDIA_ID}/file`) return { status: 200, contentType: 'image/png', body: scene.source }
  return { status: 404, body: { error: { code: 'not_found', category: 'not_found', message: 'not found', reason: 'not found' } } }
}

function generationStatus(blur: boolean) {
  return {
    availability: 'ready',
    modes: ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video'],
    backend: 'comfyui',
    phase: 'idle',
    hold_reason: null,
    queue_length: 0,
    queued: 0,
    running: null,
    model: null,
    storage: { total: { count: 1, bytes: 4096 }, image: { count: 1, bytes: 4096 }, video: { count: 0, bytes: 0 } },
    link: null,
    nsfw: { blur, classifier: { state: blur ? 'ready' : 'off', count: null, machine: null, forwarded: false } },
  }
}

function conversationRow() {
  return { id: CHAT_ID, title: 'Golden', systemPrompt: '', modelKey: 'qwen3-8b', sampling: {}, expertMode: false, preserveThinking: true, skillIds: [], createdAt: CREATED, updatedAt: CREATED, folderId: null, runningReplyId: null, compacting: false }
}

function message(id: string, seq: number, role: 'user' | 'assistant', content: string, extra: Record<string, unknown> = {}) {
  return { id, convId: CHAT_ID, seq, role, content, reasoning: '', attachments: [], textAttachments: [], toolCalls: [], stats: {}, createdAt: CREATED, variantGroup: null, isActive: true, edited: false, ...extra }
}

function messages(scene: DaemonScene) {
  const part = {
    partId: 'part-golden',
    origin: 'forced',
    kind: 'owning',
    jobId: JOB_ID,
    lastState: 'done',
    requested: { mode: 'text_to_image', prompt: 'a red fox' },
    mediaItems: [{ id: MEDIA_ID, type: 'image', width: scene.width, height: scene.height }],
  }
  return [
    message('u1', 1, 'user', '/image a red fox'),
    message('a1', 2, 'assistant', '', {
      generationParts: [part],
      timeline: [{ type: 'generation', id: part.partId }],
      parts: [{ type: 'image', partId: part.partId, job_id: JOB_ID, media_id: MEDIA_ID }],
    }),
  ]
}

function mediaRecord(scene: DaemonScene) {
  return {
    id: MEDIA_ID,
    origin: { kind: 'chat', conversation: CHAT_ID, message: 'a1' },
    job_id: JOB_ID,
    mode: 'text_to_image',
    resolved: {},
    prompt: 'a red fox',
    workflow: { name: 'sdxl-basic', version: '1' },
    media_type: 'image/png',
    bytes: scene.source.length,
    width: scene.width,
    height: scene.height,
    duration_s: null,
    created_at: CREATED,
    nsfw_verdict: 'flagged',
    nsfw_reason: '',
    nsfw_classifier_version: 'fake-1',
    nsfw_judged_at: Date.parse(CREATED),
  }
}
