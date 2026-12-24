import { expect, type Page, type Route, test } from '@playwright/test'

// The engine state chip of the navigation rail (`shell.engine_state`, MGEN-C-036.9) while a reload is pending, in a real
// browser at 1440 CSS pixels: jsdom computes no layout. The owner's clarify of revision 48: "the reload pending label
// fits on one line in the 1440 sidebar, shortened to Paused for media if needed." The real app runs on the Vite dev
// server with every daemon request answered here by `page.route` (nothing reaches a daemon or any other host); the
// status read's engine reads `reload_pending` with the model it will load again, as the real daemon's does.
//
// Measured: the label's text lines (the client rects of a range over the chip's text), the chip's box against the
// rail's, and whether the label is clipped. Controls: the same chip given a label far longer than the rail fails the
// measure, and given the clarified short label "Paused for media" passes it, so the measure can fail and can pass.

const WIDTH = 1440
const MODEL = 'Qwen3 1.7B 4bit MLX'
const MODES = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']

interface ChipLayout {
  label: string
  lines: number
  clipped: boolean
  chipRight: number
  railRight: number
}

test.use({ deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce' })

test('MGEN-C-036.9 (clarify rev 48) at 1440 px the reload pending engine label sits on one line inside the sidebar, unclipped', async ({ page }) => {
  await answerDaemon(page)
  await page.setViewportSize({ width: WIDTH, height: 900 })
  await page.goto('/workspace/chat')

  const layout = await chipLayout(page)

  expect(layout.label, 'the chip shows the reload pending label').not.toBe('')
  expect(layout.lines, `"${layout.label}" wraps onto ${layout.lines} lines in the 1440 sidebar`).toBe(1)
  expect(layout.clipped, `"${layout.label}" is clipped in the chip`).toBe(false)
  expect(layout.chipRight, 'the chip ends inside the sidebar').toBeLessThanOrEqual(layout.railRight)
})

for (const control of [
  { label: 'Unloaded for media generation while ComfyUI renders an image', fits: false },
  { label: 'Paused for media', fits: true },
]) {
  test(`MGEN-C-036.9 control: the label "${control.label}" ${control.fits ? 'passes' : 'fails'} the one-line measure`, async ({ page }) => {
    await answerDaemon(page)
    await page.setViewportSize({ width: WIDTH, height: 900 })
    await page.goto('/workspace/chat')
    await visibleChip(page)
    await page.getByTestId('shell.engine_state').evaluate((button, label) => {
      const pill = [...button.querySelectorAll<HTMLElement>(':scope > span')].find((span) => getComputedStyle(span).display !== 'none' && span.textContent?.trim())
      const text = pill && [...pill.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
      if (!text) throw new Error('the engine chip has no label text')
      text.textContent = label
    }, control.label)

    const layout = await chipLayout(page)
    expect(layout.lines === 1 && !layout.clipped, `"${layout.label}": ${layout.lines} lines, clipped ${layout.clipped}`).toBe(control.fits)
  })
}

async function visibleChip(page: Page): Promise<void> {
  const chip = page.getByTestId('shell.engine_state')
  await expect(chip).toBeVisible({ timeout: 60_000 })
  await expect(chip).toHaveAttribute('aria-label', /^Engine: (?!Running|Stopped)/, { timeout: 30_000 })
}

async function chipLayout(page: Page): Promise<ChipLayout> {
  await visibleChip(page)
  return page.getByTestId('shell.engine_state').evaluate((button) => {
    const pill = [...button.querySelectorAll<HTMLElement>(':scope > span')].find((span) => getComputedStyle(span).display !== 'none' && span.textContent?.trim())
    if (!pill) throw new Error('the engine chip shows no label pill')
    const text = [...pill.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
    const range = document.createRange()
    range.setStartBefore(text[0])
    range.setEndAfter(text[text.length - 1])
    const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)))
    const rail = button.closest('nav')
    return {
      label: pill.textContent?.trim() ?? '',
      lines: tops.size,
      clipped: pill.scrollWidth > pill.clientWidth + 1,
      chipRight: pill.getBoundingClientRect().right,
      railRight: rail ? rail.getBoundingClientRect().right : Number.POSITIVE_INFINITY,
    }
  })
}

async function answerDaemon(page: Page): Promise<void> {
  const handler = (route: Route) => {
    const answer = daemonAnswer(new URL(route.request().url()).pathname)
    if (typeof answer.body === 'string') return route.fulfill({ status: answer.status, contentType: answer.contentType, body: answer.body })
    return route.fulfill({ status: answer.status, json: answer.body })
  }
  await page.route('**/api/**', handler)
  await page.route('**/v1/**', handler)
  await page.route('**/healthz', handler)
}

function generationStatus() {
  return {
    availability: 'ready',
    modes: MODES,
    offered: ['comfyui'],
    backend: 'comfyui',
    phase: 'running',
    hold_reason: 'queue',
    queue_length: 0,
    queued: 0,
    running: { id: 'job-rendering', stage: 'rendering', step: 8, total: 20, percent: 62 },
    model: null,
    storage: { total: { count: 0, bytes: 0 }, image: { count: 0, bytes: 0 }, video: { count: 0, bytes: 0 } },
    link: null,
    nsfw: { blur: false, classifier: { state: 'off', count: null, machine: null, forwarded: false } },
  }
}

function daemonAnswer(path: string): { status: number; body: unknown; contentType?: string } {
  const generation = generationStatus()
  const snapshot = { status: generation, availability: { state: 'ready', modes: MODES }, queue: { phase: 'running', hold_reason: 'queue', queued: 0, running: generation.running, model: null, jobs: [] }, jobs: [] }
  if (path === '/api/v1/events') return { status: 200, contentType: 'text/event-stream', body: `event: mgen.snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` }
  if (path === '/api/v1/auth/whoami') return { status: 200, body: { capabilities: ['models:use', 'models:load', 'config:read', 'config:write', 'media:generate'] } }
  if (path === '/api/v1/status') {
    const engine = { id: 'mlx', name: 'MLX (mlx-lm 0.32.2)', state: 'reload_pending', pendingReload: { modelKey: 'qwen3-1.7b-4bit-mlx', modelName: MODEL } }
    return { status: 200, body: { version: '1.0.0-test', engine, model: null, bench: { running: false }, downloads: { active: 0 }, telemetryLevel: 'off', uptimeSec: 1, mediaGeneration: generation } }
  }
  if (path === '/api/v1/settings/network') return { status: 200, body: { lanBind: false, lanUrl: '', hasApiKey: true, requireApiKey: true, isHost: true } }
  if (path === '/api/v1/media-generation/status') return { status: 200, body: generation }
  if (path === '/api/v1/media-generation/availability') return { status: 200, body: { state: 'ready', modes: MODES } }
  if (path === '/api/v1/conversations') return { status: 200, body: { conversations: [], nextCursor: null } }
  if (path === '/api/v1/models') return { status: 200, body: { models: [], scanning: false, lastScanAt: '' } }
  return { status: 404, body: { error: { code: 'not_found', category: 'not_found', message: 'not found', reason: 'not found' } } }
}
