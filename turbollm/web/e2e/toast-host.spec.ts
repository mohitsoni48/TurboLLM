import { expect, type Page, type Route, test } from '@playwright/test'

// flow:tsup-toast-running-app (TSUP-C-042.2): the running app, through its real entry point (src/main.tsx on the Vite
// dev server), mounts one toast host, so one toast call shows one toast. Every daemon request is answered here by
// `page.route` (nothing reaches a daemon on :6996 or any other host). The media settings write is refused as the
// daemon refuses MGNB-C-002.4's write (a credential without config write: 403 `forbidden`). Sonner labels its
// notification region "Notifications <hotkey>", one per mounted host.

const NOTIFICATION_REGIONS = 'section[aria-label^="Notifications"]'
const TOASTS = '[data-sonner-toast]'
const REFUSAL = 'forbidden'
const CHAT_ID = 'A'
const CREATED = '2026-12-22T10:00:00.000Z'

test('TSUP-C-042.2 the running app mounts one toast host on chat and on Settings, and a refused settings write shows one toast', async ({ page }) => {
  const writes = await answerDaemon(page)

  const chatRead = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/conversations/${CHAT_ID}`)
  await page.goto(`/workspace/chat/${CHAT_ID}`)
  await chatRead
  await expect(page.locator(NOTIFICATION_REGIONS)).toHaveCount(1)

  await page.goto('/settings?section=media_generation')
  const section = page.getByTestId('mgen.settings.section')
  await expect(section).toBeVisible({ timeout: 15_000 })
  await expect(page.locator(NOTIFICATION_REGIONS)).toHaveCount(1)

  const blurSwitch = section.getByTestId('mgnb.settings.blur')
  await expect(blurSwitch).toBeVisible()
  const control = (await blurSwitch.getAttribute('role')) === 'switch' ? blurSwitch : blurSwitch.getByRole('switch')
  await control.click()

  const refusals = page.locator(TOASTS).filter({ hasText: REFUSAL })
  await expect(refusals.first()).toBeVisible()
  expect(writes.blurWrites).toEqual([true])
  await expect(refusals).toHaveCount(1)
  await expect(page.locator(TOASTS)).toHaveCount(1)
})

interface SettingsWrites {
  readonly blurWrites: unknown[]
}

/** Answers every daemon request the chat screen and Settings make, and refuses each settings write. */
async function answerDaemon(page: Page): Promise<SettingsWrites> {
  const writes: SettingsWrites = { blurWrites: [] }
  const handler = (route: Route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/v1/settings' && request.method() === 'PATCH') {
      const body = request.postDataJSON() as { mediaGeneration?: { blurNsfw?: unknown } } | null
      writes.blurWrites.push(body?.mediaGeneration?.blurNsfw)
      return route.fulfill({ status: 403, json: { error: { code: REFUSAL, category: REFUSAL, message: REFUSAL, reason: REFUSAL } } })
    }
    const answer = daemonAnswer(request.method(), path)
    if (typeof answer.body === 'string') return route.fulfill({ status: answer.status, contentType: answer.contentType, body: answer.body })
    return route.fulfill({ status: answer.status, json: answer.body })
  }
  await page.route('**/api/**', handler)
  await page.route('**/v1/**', handler)
  await page.route('**/healthz', handler)
  return writes
}

function daemonAnswer(method: string, path: string): { status: number; body: unknown; contentType?: string } {
  const generation = generationStatus()
  if (path === '/api/v1/events') {
    const snapshot = { status: generation, availability: { state: 'ready', modes: generation.modes }, queue: { phase: 'idle', hold_reason: null, queued: 0, running: null, model: null, jobs: [] }, jobs: [] }
    return { status: 200, contentType: 'text/event-stream', body: `event: mgen.snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` }
  }
  if (path === '/api/v1/status') return { status: 200, body: { version: '1.0.0-test', engine: { id: 'llama', name: 'llama.cpp', state: 'running' }, model: { key: 'qwen3-8b', name: 'Qwen3 8B', ctx: 8192 }, bench: { running: false }, downloads: { active: 0 }, telemetryLevel: 'off', uptimeSec: 1, mediaGeneration: generation } }
  if (path === '/api/v1/settings') return { status: 200, body: settings() }
  if (path === '/api/v1/settings/network') return { status: 200, body: { lanBind: true, lanUrl: 'http://192.168.1.20:6996', hasApiKey: true, requireApiKey: true, isHost: false } }
  if (path === '/api/v1/media-generation/status') return { status: 200, body: generation }
  if (path === '/api/v1/models') return { status: 200, body: { models: [{ key: 'qwen3-8b', name: 'Qwen3 8B', compatibleWithActiveEngine: true }], scanning: false, lastScanAt: '' } }
  if (path === '/api/v1/folders') return { status: 200, body: { folders: [] } }
  if (path === '/api/v1/skills') return { status: 200, body: [] }
  if (path === '/api/v1/conversations' && method === 'GET') return { status: 200, body: { conversations: [conversationRow()], nextCursor: null } }
  if (path === `/api/v1/conversations/${CHAT_ID}`) return { status: 200, body: { ...conversationRow(), messages: [message('u1', 1, 'user', 'hello'), message('a1', 2, 'assistant', 'hi')] } }
  if (path === `/api/v1/conversations/${CHAT_ID}/stream`) return { status: 200, contentType: 'text/event-stream', body: '' }
  return { status: 404, body: { error: { code: 'not_found', category: 'not_found', message: 'not found', reason: 'not found' } } }
}

function settings() {
  return {
    idleTtlMinutes: 60,
    vramHeadroomMb: 1024,
    port: 6996,
    autoGenerateTitles: true,
    openBrowserOnStart: true,
    autoLoadOnStart: false,
    modelDefaults: { ctx: 8192, ngl: 99, imageMaxTokens: 0, maxTokens: 0 },
    telemetryLevel: 'off',
    lanBind: true,
    requireApiKey: true,
    comfyui: { enabled: true, url: 'http://192.168.1.50:8188', reverseGate: false, gatePath: '' },
    gateway: { autoSwap: true, keepN: 1 },
    hfTokenSet: false,
    ghTokenSet: false,
    experimental: { memory: false },
    mediaGeneration: { backend: 'comfyui', sharesGpu: null, linkId: null, blurNsfw: false },
  }
}

function generationStatus() {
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
    storage: { total: { count: 0, bytes: 0 }, image: { count: 0, bytes: 0 }, video: { count: 0, bytes: 0 } },
    link: null,
    nsfw: { blur: false, classifier: { state: 'off', count: null, machine: null, forwarded: false } },
  }
}

function conversationRow() {
  return { id: CHAT_ID, title: 'Toast host', systemPrompt: '', modelKey: 'qwen3-8b', sampling: {}, expertMode: false, preserveThinking: true, skillIds: [], createdAt: CREATED, updatedAt: CREATED, folderId: null, runningReplyId: null, compacting: false }
}

function message(id: string, seq: number, role: 'user' | 'assistant', content: string) {
  return { id, convId: CHAT_ID, seq, role, content, reasoning: '', attachments: [], textAttachments: [], toolCalls: [], stats: {}, createdAt: CREATED, variantGroup: null, isActive: true, edited: false }
}
