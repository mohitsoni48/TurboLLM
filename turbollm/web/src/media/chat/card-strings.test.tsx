// Chat-owned generation text comes from `mgch.` and `mgen.` string keys (checks.md inspect:mgch-string-keys): the real
// app runs under a pseudo-locale catalogue given through the parent's strings provider (web/src/media/mgen-strings.ts,
// `MgenStringsProvider`), which the planned web/src/media/chat/mgch-strings.ts extends with the `mgch.*` catalogue
// (plan section 2), and every visible text and accessible name of the panel, the cards at each stage and end, a setup
// card, done image and video results with Details, and a waiting reply is collected: anything outside the
// pseudo-locale markers that is not user content (a prompt, a model or workflow name) or a number is hard-coded.
import '../../test/mgch-chat-app'
import { type ChatDaemon, type GenerationPartWire, installChatDaemon, type LiveTurn, type MessageWire, messageWire } from '../../test/mgch-chat-daemon'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentType, ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusTarget } from '../../test/mgen-a11y'
import { type RenderedApp, renderApp } from '../../test/mgen-app'
import { pseudoLocalised, unmarkedText } from '../../test/mgen-spec-strings'
import {
  attachFrames,
  CHAT_ID,
  chatShows,
  endedJob,
  FOX,
  generationPart,
  installCardRoutes,
  mediaRecord,
  MODEL_NAME,
  pageAttached,
  renderingJob,
  replyWire,
  runningChat,
  waitingFor,
} from '../../test/mgch-card-scene'
import { CHAT_STRINGS, chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 60_000 })

type Catalogue = Record<string, string>
type StringsModule = Record<string, unknown>

const parentStrings = import.meta.glob<StringsModule>('../mgen-strings.ts')
const plannedChatStrings = import.meta.glob<StringsModule>('./mgch-strings.ts')

let daemon: ChatDaemon | undefined
let app: RenderedApp | undefined

afterEach(() => {
  app?.unmount()
  app = undefined
  daemon?.uninstall()
  daemon = undefined
  localStorage.clear()
})

/** The exported catalogue of `module` whose keys all start with `prefix`. */
function catalogueOf(module: StringsModule, prefix: string, file: string): Catalogue {
  for (const value of Object.values(module)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const keys = Object.keys(value)
      if (keys.length > 0 && keys.every((key) => key.startsWith(prefix))) return value as Catalogue
    }
  }
  throw new Error(`${file} exports no catalogue object keyed by ${prefix} string keys`)
}

/** The pseudo-locale catalogue of both prefixes and the provider that gives it to the app. */
async function pseudoLocale(): Promise<{ Provider: ComponentType<{ catalogue: Catalogue; children: ReactNode }>; catalogue: Catalogue }> {
  const loadChat = plannedChatStrings['./mgch-strings.ts']
  if (!loadChat) throw new Error('MGCH-C-070.1: planned seam web/src/media/chat/mgch-strings.ts is missing (plan section 2, the mgch.* catalogue)')
  const chat = catalogueOf(await loadChat(), 'mgch.', 'web/src/media/chat/mgch-strings.ts')
  for (const [key, text] of Object.entries(CHAT_STRINGS).filter(([key]) => key.startsWith('mgch.'))) expect(chat[key], `catalogue text of ${key}`).toBe(text)
  const parent = await parentStrings['../mgen-strings.ts']()
  const Provider = parent.MgenStringsProvider as ComponentType<{ catalogue: Catalogue; children: ReactNode }>
  const english = { ...catalogueOf(parent, 'mgen.', 'web/src/media/mgen-strings.ts'), ...chat }
  return { Provider, catalogue: Object.fromEntries(Object.entries(english).map(([key, text]) => [key, pseudoLocalised(text)])) }
}

/** User content and filled values the UI shows unmarked: prompts, the model, the workflow, the negative prompt. */
const USER_CONTENT = [FOX, 'waves', 'fox', MODEL_NAME, 'flux-dev-turbo', '3b', 'blurry', 'sdxl-basic', 'media:generate']
const VALUE_TOKENS = /[\d\s.,:;()%/+\-–—·×]+|\b[kKMGT]?i?B\b/g

/** Every visible text and accessible name inside `element` that is not inside pseudo-locale markers. */
function unmarkedWords(element: Element): string[] {
  const texts = [element.textContent ?? '']
  for (const node of [element, ...element.querySelectorAll('*')]) {
    for (const attribute of ['aria-label', 'title', 'placeholder', 'alt']) {
      const value = node.getAttribute(attribute)
      if (value) texts.push(value)
    }
  }
  return texts.flatMap((text) => {
    let rest = unmarkedText(text)
    for (const value of [...USER_CONTENT].sort((a, b) => b.length - a.length)) rest = rest.split(value).join(' ')
    const left = rest.replace(VALUE_TOKENS, ' ').trim()
    return left ? [left] : []
  })
}

/** Unmarked text of every element with test ID `id`, labelled for the failure message. */
function unmarkedIn(id: string, state: string): string[] {
  return screen.queryAllByTestId(id).flatMap((element) => unmarkedWords(element).map((words) => `${id} (${state}): ${words}`))
}

const DONE_IMAGE = [{ id: 'm-img', type: 'image' as const, width: 1024, height: 768 }]
const DONE_VIDEO = [{ id: 'm-vid', type: 'video' as const, width: 1280, height: 720, durationS: 2 }]

/** One forced reply per card state, in order, then the held reply to "hello". */
function everyCardState(): { parts: GenerationPartWire[]; jobs: Record<string, unknown>[] } {
  const part = (id: string, fields: Partial<GenerationPartWire> = {}) => generationPart({ partId: `p-${id}`, jobId: `j-${id}`, lastState: 'queued', ...fields })
  return {
    parts: [
      part('queued'),
      part('starting'),
      part('freeing'),
      part('rendering', { lastState: 'rendering' }),
      part('saving', { lastState: 'saving' }),
      part('failed', { lastState: 'failed' }),
      part('cancelled', { lastState: 'cancelled' }),
      part('interrupted', { lastState: 'interrupted' }),
      part('setup', { jobId: null, lastState: 'refused', refusal: { category: 'not_configured', reason: chatText('mgen.error.not_configured') } }),
      part('image', { lastState: 'done', mediaItems: DONE_IMAGE }),
      part('video', { lastState: 'done', mediaItems: DONE_VIDEO, requested: { mode: 'text_to_video', prompt: 'waves' } }),
    ],
    jobs: [
      { id: 'j-queued', state: 'queued', stage: 'queued', step: null, total: null, percent: null, jobs_ahead: 2, preview: null, media_ids: [] },
      { id: 'j-starting', state: 'starting', stage: 'starting_backend', step: null, total: null, percent: null, jobs_ahead: 0, preview: null, media_ids: [] },
      { id: 'j-freeing', state: 'freeing_gpu', stage: 'freeing_gpu', step: null, total: null, percent: null, jobs_ahead: 0, preview: null, media_ids: [], model: MODEL_NAME },
      renderingJob('j-rendering', 5, 20, 25.5),
      { ...renderingJob('j-saving', 20, 20, 100), state: 'saving', stage: 'saving' },
      endedJob('j-failed', 'failed', { category: 'backend_failed', reason: chatText('mgen.error.backend_failed', { detail: 'CUDA out of memory' }) }),
      endedJob('j-cancelled', 'cancelled'),
      endedJob('j-interrupted', 'interrupted'),
      endedJob('j-image', 'done', { mediaIds: ['m-img'] }),
      endedJob('j-video', 'done', { mediaIds: ['m-vid'] }),
    ],
  }
}

const DETAILS = {
  job: {
    id: 'j-image',
    mode: 'text_to_image',
    requested: { prompt: FOX, negative_prompt: 'blurry', seed: null, steps: 20 },
    resolved: { seed: 1234567, steps: 20, width: 1024, height: 768 },
    workflow: { name: 'flux-dev-turbo', version: '3b' },
    ignored_fields: ['negative_prompt'],
    media_ids: ['m-img'],
  },
  media: [mediaRecord('m-img')],
}

describe('chat-owned generation text', () => {
  it('MGCH-C-070.1 every visible text of the panel, the cards, the setup card, the results with Details and the waiting reply comes from an mgch. or mgen. string key', async () => {
    const { Provider, catalogue } = await pseudoLocale()
    // Control: the collection reports a string shown without its key.
    const control = document.createElement('div')
    control.innerHTML = `<span>${pseudoLocalised(chatText('mgch.card.retry'))}</span><button aria-label="${chatText('mgch.card.cancel')}"></button>`
    expect(unmarkedWords(control), 'the control string').toEqual([chatText('mgch.card.cancel')])
    Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: () => {} })
    daemon = installChatDaemon()
    const routes = installCardRoutes(daemon)
    const { parts, jobs } = everyCardState()
    const earlier: MessageWire[] = parts.flatMap((part, index) => [
      messageWire(CHAT_ID, `u-${index}`, 2 * index + 1, 'user', `/image ${String(part.requested.prompt)}`),
      replyWire(CHAT_ID, `a-${index}`, 2 * index + 2, [{ part }]),
    ])
    const turn: LiveTurn = runningChat(daemon, 'hello', earlier)
    for (const job of jobs) daemon.jobs.set(String(job.id), job)
    daemon.media_items.set('m-img', mediaRecord('m-img', { jobId: 'j-image' }))
    daemon.media_items.set('m-vid', mediaRecord('m-vid', { type: 'video', width: 1280, height: 720, durationS: 2, prompt: 'waves', jobId: 'j-video' }))
    daemon.details.set('p-image', DETAILS)
    daemon.details.set('p-video', { ...DETAILS, job: { ...DETAILS.job, id: 'j-video', mode: 'text_to_video', requested: { prompt: 'waves', seed: 7, steps: 20 } } })
    routes.modelWait = waitingFor(2)
    app = await renderApp(`/chat/${CHAT_ID}`, (tree) => <Provider catalogue={catalogue}>{tree}</Provider>)
    await chatShows('hello')
    await pageAttached(daemon)
    await turn.push(...attachFrames(), { seq: 1, event: 'waiting', data: { count: 2 } })
    await daemon.emit('mgen.preview', { job: 'j-rendering', seq: 1, mime: 'image/png', data: btoa('preview frame 1') })
    const user = userEvent.setup()

    await waitFor(() => expect(screen.queryAllByTestId('mgch.card').length, 'cards').toBeGreaterThanOrEqual(8), { timeout: 5_000 })
    await screen.findByTestId('mgch.setup_card')
    await screen.findByTestId('mgch.result.video')
    await screen.findByTestId('mgch.wait')
    for (const details of screen.getAllByTestId('mgch.result.details')) fireEvent.click(focusTarget(details))
    await screen.findAllByTestId('mgch.result.details_panel')
    const found = [
      ...unmarkedIn('mgch.card', 'every stage and end'),
      ...unmarkedIn('mgch.setup_card', 'not configured'),
      ...unmarkedIn('mgch.result.image', 'done image'),
      ...unmarkedIn('mgch.result.video', 'done video'),
      ...unmarkedIn('mgch.result.details', 'Details'),
      ...unmarkedIn('mgch.result.use_as_input', 'Use as input'),
      ...unmarkedIn('mgch.result.details_panel', 'Details open'),
      ...unmarkedIn('mgch.wait', 'waiting reply'),
    ]

    await user.click(focusTarget(screen.getByTestId('mgch.panel.open')))
    const panel = await screen.findByTestId('mgch.panel')
    found.push(...unmarkedIn('mgch.panel.open', 'open button'), ...unmarkedIn('mgch.panel', 'image mode'))
    await user.click(focusTarget(within(panel).getByTestId('mgch.panel.mode_video')))
    found.push(...unmarkedIn('mgch.panel', 'video mode'))
    await user.click(focusTarget(within(panel).getByTestId('mgch.panel.advanced')))
    found.push(...unmarkedIn('mgch.panel', 'Advanced expanded'))
    await user.type(focusTarget(within(panel).getByTestId('mgch.panel.prompt')), 'fox')
    const steps = focusTarget(within(panel).getByTestId('mgch.panel.steps'))
    await user.clear(steps)
    await user.type(steps, '0')
    await user.click(focusTarget(within(panel).getByTestId('mgch.panel.generate')))
    await within(panel).findByTestId('mgch.panel.field_error')
    found.push(...unmarkedIn('mgch.panel', 'a field error'))

    expect(found).toEqual([])
  })

})
