// What the composer and generation panel tests of media-generation/chat need from the daemon beyond the shared chat
// daemon (mgch-chat-daemon.ts), added by wrapping its `fetch` from `openChatApp`'s `prepare` step:
// - the workflows capabilities read the panel takes its size presets, workflow list, ranges, defaults and unused
//   fields from (MGWF-C-060, owner clarification SF-20), `GET /api/v1/media-generation/workflows/capabilities`;
// - the conversation update a skill turned on from the composer writes (`PATCH /api/v1/conversations/:id`), which
//   the shared daemon does not answer;
// - a gate that holds chat sends unanswered until the test opens it, for the "disabled until the answer" check.
// Every request answered here is recorded in the daemon's request log beside the others, so "no request left the
// page's origin" still covers the whole page.
import { vi } from 'vitest'
import type { ChatDaemon, ConversationWire } from './mgch-chat-daemon'

const PAGE_ORIGIN = 'http://localhost:3000'
export const WORKFLOW_CAPABILITIES_PATH = '/api/v1/media-generation/workflows/capabilities'

export interface SizePreset {
  name: 'square' | 'portrait' | 'landscape'
  width: number
  height: number
  default?: true
}

export interface WorkflowField {
  supported: boolean
  range?: [number, number]
  default?: number | string
  multiple?: boolean
  presets?: SizePreset[]
}

export interface WorkflowCapability {
  id: string
  name: string
  version: number
  kind: 'default' | 'imported'
  readiness: string
  fields: Record<string, WorkflowField>
}

export interface WorkflowCapabilities {
  modes: Record<string, { active: string; workflows: WorkflowCapability[] }>
}

const PARENT_SEED_RANGE: [number, number] = [0, 4_294_967_295]
const STEPS_RANGE: [number, number] = [1, 150]

/** The text to image presets: two of the three names, so a panel that offers all three did not read them. */
export const IMAGE_PRESETS: SizePreset[] = [
  { name: 'square', width: 1024, height: 1024, default: true },
  { name: 'landscape', width: 1344, height: 768 },
]
const VIDEO_PRESETS: SizePreset[] = [
  { name: 'landscape', width: 832, height: 480, default: true },
  { name: 'portrait', width: 480, height: 832 },
]

/** The video workflows' length: a range narrower than the parent's and a default no panel would pick by itself. */
export const VIDEO_LENGTH = { range: [2, 8] as [number, number], default: 6 }

/** W1 maps seed, steps and negative prompt; W2 maps seed and steps only (checks.md flow:mgch-panel-advanced). */
export const W1 = { id: 'wf-image-detailed', name: 'Detailed image' } as const
export const W2 = { id: 'wf-image-sketch', name: 'Quick sketch' } as const

function sized(presets: SizePreset[]): Record<string, WorkflowField> {
  return { width: { supported: true, presets }, height: { supported: true, presets } }
}

function imageWorkflow(id: string, name: string, mapsNegativePrompt: boolean, inputImage: boolean): WorkflowCapability {
  return {
    id,
    name,
    version: 1,
    kind: id === W2.id ? 'imported' : 'default',
    readiness: 'ready',
    fields: {
      prompt: { supported: true },
      negative_prompt: { supported: mapsNegativePrompt },
      seed: { supported: true, range: PARENT_SEED_RANGE },
      steps: { supported: true, range: STEPS_RANGE, default: 20 },
      ...sized(IMAGE_PRESETS),
      input_image: { supported: inputImage, multiple: false },
    },
  }
}

function videoWorkflow(id: string, inputImage: boolean): WorkflowCapability {
  return {
    id,
    name: inputImage ? 'Animate image' : 'Short clip',
    version: 1,
    kind: 'default',
    readiness: 'ready',
    fields: {
      prompt: { supported: true },
      negative_prompt: { supported: true },
      seed: { supported: true, range: PARENT_SEED_RANGE },
      steps: { supported: true, range: STEPS_RANGE, default: 30 },
      ...sized(VIDEO_PRESETS),
      length_s: { supported: true, range: VIDEO_LENGTH.range, default: VIDEO_LENGTH.default },
      input_image: { supported: inputImage, multiple: false },
    },
  }
}

/** The workflows of every mode as MGWF-C-060's capabilities read returns them. */
export const WORKFLOW_CAPABILITIES: WorkflowCapabilities = {
  modes: {
    text_to_image: { active: W1.id, workflows: [imageWorkflow(W1.id, W1.name, true, false), imageWorkflow(W2.id, W2.name, false, false)] },
    image_to_image: { active: 'wf-image-edit', workflows: [imageWorkflow('wf-image-edit', 'Edit image', true, true)] },
    text_to_video: { active: 'wf-video-clip', workflows: [videoWorkflow('wf-video-clip', false)] },
    image_to_video: { active: 'wf-video-animate', workflows: [videoWorkflow('wf-video-animate', true)] },
  },
}

export interface ComposerRoutes {
  /** The JSON body of every chat send (`POST .../messages`) as it left the page, also those still held at the gate. */
  arrivedSends(): Record<string, unknown>[]
  /** Holds every following chat send unanswered until `openSendGate`. */
  holdSends(): void
  /** Lets the held sends through to the chat daemon's queued answers, in the order they arrived. */
  openSendGate(): void
}

/** Wraps the installed chat daemon's `fetch` with the routes above. Call from `openChatApp`'s `prepare`. */
export function serveComposerRoutes(daemon: ChatDaemon, capabilities: WorkflowCapabilities = WORKFLOW_CAPABILITIES): ComposerRoutes {
  const chatFetch = globalThis.fetch
  const arrived: Record<string, unknown>[] = []
  const held: (() => void)[] = []
  let isHolding = false

  const record = (method: string, url: URL, body: unknown) => daemon.requests.push({ method, href: url.href, path: url.pathname, body })

  const updateConversation = (conversation: ConversationWire | undefined, patch: Record<string, unknown>): Response => {
    if (!conversation) return json(404, { error: { code: 'not_found', message: 'Conversation not found.' } })
    Object.assign(conversation, patch)
    const { messages: _messages, ...row } = conversation
    return json(200, row)
  }

  const routed = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, PAGE_ORIGIN)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const body = typeof init?.body === 'string' ? parsed(init.body) : null
    if (url.origin === PAGE_ORIGIN && url.pathname === WORKFLOW_CAPABILITIES_PATH && method === 'GET') {
      record(method, url, null)
      return json(200, structuredClone(capabilities))
    }
    const conversation = /^\/api\/v1\/conversations\/([^/]+)$/.exec(url.pathname)
    if (url.origin === PAGE_ORIGIN && conversation && method === 'PATCH') {
      record(method, url, body)
      return updateConversation(daemon.conversations.get(decodeURIComponent(conversation[1])), (body ?? {}) as Record<string, unknown>)
    }
    if (url.origin === PAGE_ORIGIN && /^\/api\/v1\/conversations\/[^/]+\/messages$/.test(url.pathname) && method === 'POST') {
      arrived.push((body ?? {}) as Record<string, unknown>)
      if (isHolding) await new Promise<void>((release) => held.push(release))
    }
    return chatFetch(input, init)
  })
  vi.stubGlobal('fetch', routed)

  return {
    arrivedSends: () => [...arrived],
    holdSends: () => {
      isHolding = true
    },
    openSendGate: () => {
      isHolding = false
      for (const release of held.splice(0)) release()
    },
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return text
    throw error
  }
}
