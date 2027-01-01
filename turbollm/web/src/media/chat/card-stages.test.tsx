// The progress card in a reply follows its job (checks.md flow:mgch-card-stages, flow:mgch-card-percent,
// flow:mgch-card-previews, a11y:mgch-card-announcements): title, prompt, the parent's stage text, a whole percent that
// never goes down, one preview at a time, the result in place of the card once the job is done, and one polite
// announcement per stage change. Runs the real app at the chat (`openChatApp`) over the chat daemon; the job's status
// read and its `mgen.job` / `mgen.preview` events are the parent's (plan section 2, useJobCard).
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { recordAnnouncements } from '../../test/mgen-a11y'
import { wholePercent } from '../../test/mgen-spec-strings'
import { type ChatDaemon, jobSnapshot } from '../../test/mgch-chat-daemon'
import {
  CHAT_ID,
  chatShows,
  endedJob,
  FOX,
  findCard,
  forcedChat,
  generationPart,
  inCard,
  installCardRoutes,
  JOB_ID,
  MODEL_NAME,
  chatMediaItem,
  progressValue,
  renderingJob,
  shownText,
  stageOf,
} from '../../test/mgch-card-scene'
import { chatPattern, chatText } from '../../test/mgch-spec'

// The whole app loads its screens' code on first use, which a cold run can take seconds for.
vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeChatApp()
  vi.useRealTimers()
})

/** Opens the chat holding the reply to `/image a red fox`, whose job's status read answers `status`. */
async function openForcedReply(status: Record<string, unknown>): Promise<ChatDaemon> {
  const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
    installCardRoutes(d)
    forcedChat(d, [generationPart({ jobId: String(status.id) })])
    d.jobs.set(String(status.id), status)
  })
  await chatShows(`/image ${FOX}`)
  return daemon
}

/** Sends one job snapshot, as the parent's queue does, and lets the page apply it. */
function publish(daemon: ChatDaemon, snapshot: Record<string, unknown>): Promise<void> {
  return daemon.publishJob(snapshot)
}

const PNG_FRAME = (n: number) => btoa(`preview frame ${n}`)

describe('the progress card follows its job', () => {
  it('MGCH-C-030.1 a job third in the queue shows queued with 2 ahead, then 1 ahead when the first job ends', async () => {
    const daemon = await openForcedReply(jobSnapshot('three', { jobs_ahead: 2 }))

    const card = await findCard()
    expect(shownText(inCard(card, 'mgch.card.title'))).toBe(chatText('mgch.card.title_image'))
    expect(shownText(inCard(card, 'mgch.card.prompt'))).toContain(FOX)
    expect(stageOf(card)).toBe(chatText('mgen.stage.queued', { ahead: 2 }))

    await publish(daemon, endedJob('one', 'done', { mediaIds: ['m-one'] }))
    await publish(daemon, jobSnapshot('three', { jobs_ahead: 1 }))

    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.stage.queued', { ahead: 1 })), { timeout: 2_000 })
  })

  it('MGCH-C-030.2 a rendering job shows rendering with the current step and the total', async () => {
    const daemon = await openForcedReply(jobSnapshot(JOB_ID))
    const card = await findCard()

    await publish(daemon, renderingJob(JOB_ID, 5, 20, 25))

    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.stage.rendering', { step: 5, total: 20 })), { timeout: 2_000 })
    expect(shownText(inCard(card, 'mgch.card.title'))).toBe(chatText('mgch.card.title_image'))
    expect(shownText(inCard(card, 'mgch.card.prompt'))).toContain(FOX)
  })

  it('MGCH-C-030.3 the last job of a queue shows its result on the card at once while the model reloads, and the card never shows the reloading text', async () => {
    const daemon = await openForcedReply(renderingJob(JOB_ID, 19, 20, 95))
    daemon.seed(chatMediaItem('m-1'))
    const card = await findCard()
    const reloadingText = chatText('mgen.stage.reloading', { model: MODEL_NAME })
    const shownWhileRunning: string[] = []
    const sample = () => {
      for (const each of screen.queryAllByTestId('mgch.card')) shownWhileRunning.push(shownText(each))
    }
    const sampler = new MutationObserver(sample)
    sampler.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })

    try {
      await publish(daemon, { ...renderingJob(JOB_ID, 20, 20, 100), state: 'saving', stage: 'saving' })
      await publish(daemon, endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
      await daemon.emit('mgen.queue', { phase: 'reloading', hold_reason: 'queue', queued: 0, running: null, model: MODEL_NAME })
      await daemon.emit('mgen.model_wait', { held: true, reads: 'mgen.stage.reloading', count: null, model: MODEL_NAME })

      await waitFor(() => expect(inCard(card, 'mgch.result.image'), 'the result inside the card').not.toBeNull(), { timeout: 1_000 })
      sample()
    } finally {
      sampler.disconnect()
    }
    expect(shownWhileRunning.length).toBeGreaterThan(0)
    expect(shownWhileRunning.filter((text) => text.includes(reloadingText))).toEqual([])
  })
})

describe('the card shows a whole percent that never goes down', () => {
  it('MGCH-C-031.3 a job at 42.7 percent shows 42 percent on the card and as the progress bar value, with no decimal part', async () => {
    const daemon = await openForcedReply(jobSnapshot(JOB_ID))
    const card = await findCard()

    await publish(daemon, renderingJob(JOB_ID, 8, 20, 42.7))

    await waitFor(() => expect(shownText(inCard(card, 'mgch.card.percent'))).toBe(wholePercent(42.7)), { timeout: 2_000 })
    const progress = inCard(card, 'mgch.card.progress')
    expect(progress, 'the progress bar').not.toBeNull()
    expect(progressValue(progress as HTMLElement).value).toBe(42)
  })

  it('MGCH-C-031.4 a job at 99.9 percent shows 99, not 100', async () => {
    const daemon = await openForcedReply(jobSnapshot(JOB_ID))
    const card = await findCard()

    await publish(daemon, renderingJob(JOB_ID, 19, 20, 99.9))

    await waitFor(() => expect(shownText(inCard(card, 'mgch.card.percent'))).toBe(wholePercent(99.9)), { timeout: 2_000 })
    expect(shownText(inCard(card, 'mgch.card.percent'))).not.toBe(wholePercent(100))
    expect(progressValue(inCard(card, 'mgch.card.progress') as HTMLElement).value).toBe(99)
  })

  it('MGCH-C-031.1 at every sample the card shows the parent percent of the job rounded down', async () => {
    const daemon = await openForcedReply(jobSnapshot(JOB_ID))
    const card = await findCard()

    for (const [step, percent] of [
      [0, 0],
      [5, 25],
      [12, 63.9],
      [20, 100],
    ] as const) {
      await publish(daemon, renderingJob(JOB_ID, step, 20, percent))
      await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.stage.rendering', { step, total: 20 })), { timeout: 2_000 })
      expect(shownText(inCard(card, 'mgch.card.percent')), `at ${percent}`).toBe(wholePercent(percent))
      expect(progressValue(inCard(card, 'mgch.card.progress') as HTMLElement).value, `bar at ${percent}`).toBe(Math.floor(percent))
    }
  })

  it('MGCH-C-031.2 across a second sampling pass whose progress starts lower, the card percent does not decrease', async () => {
    const daemon = await openForcedReply(jobSnapshot(JOB_ID))
    const card = await findCard()
    const shown: string[] = []

    // Step numbers move on every snapshot, so each one is seen applied (its stage text) before the percent is read.
    for (const [step, percent] of [
      [2, 10],
      [9, 48.5],
      [10, 50.2],
      [11, 31.0],
      [17, 55.9],
    ] as const) {
      await publish(daemon, renderingJob(JOB_ID, step, 20, percent))
      await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.stage.rendering', { step, total: 20 })), { timeout: 2_000 })
      shown.push(shownText(inCard(card, 'mgch.card.percent')))
    }

    expect(shown).toEqual([10, 48, 50, 50, 55].map((percent) => wholePercent(percent)))
  })
})

describe('live previews in the card', () => {
  it('MGCH-C-032.1 a preview frame sent while rendering appears in the card with the preview alt text', async () => {
    const daemon = await openForcedReply(renderingJob(JOB_ID, 2, 20, 10))
    const card = await findCard()

    await daemon.emit('mgen.preview', { job: JOB_ID, seq: 1, mime: 'image/png', data: PNG_FRAME(1) })

    await waitFor(() => expect(inCard(card, 'mgch.card.preview'), 'the preview').not.toBeNull(), { timeout: 2_000 })
    expect(inCard(card, 'mgch.card.preview')).toHaveAttribute('alt', chatText('mgch.card.preview_alt', { kind: 'image' }))
  })

  it('MGCH-C-032.2 a newer frame replaces the shown one and the card never shows two previews', async () => {
    const daemon = await openForcedReply(renderingJob(JOB_ID, 2, 20, 10))
    const card = await findCard()
    const counts: number[] = []
    const count = () => counts.push(card.querySelectorAll('[data-testid="mgch.card.preview"]').length)
    const sampler = new MutationObserver(count)
    sampler.observe(card, { childList: true, subtree: true, attributes: true })

    try {
      for (const seq of [1, 2, 3]) {
        await daemon.emit('mgen.preview', { job: JOB_ID, seq, mime: 'image/png', data: PNG_FRAME(seq) })
        await publish(daemon, renderingJob(JOB_ID, 2 * seq + 2, 20, 10 * seq + 10))
      }
      await waitFor(() => expect(inCard(card, 'mgch.card.preview')).not.toBeNull(), { timeout: 2_000 })
    } finally {
      sampler.disconnect()
    }

    const source = inCard(card, 'mgch.card.preview')?.getAttribute('src') ?? ''
    expect(source.includes(PNG_FRAME(3)) || /[?&]seq=3\b/.test(source), `the shown preview is frame 3: ${source.slice(0, 80)}`).toBe(true)
    expect(counts.length).toBeGreaterThan(0)
    expect(Math.max(...counts), 'previews shown at once').toBe(1)
  })

  it('MGCH-C-032.3 once the job is done the card shows the result and no preview', async () => {
    const daemon = await openForcedReply(renderingJob(JOB_ID, 2, 20, 10))
    daemon.seed(chatMediaItem('m-1'))
    const card = await findCard()
    await daemon.emit('mgen.preview', { job: JOB_ID, seq: 1, mime: 'image/png', data: PNG_FRAME(1) })
    await waitFor(() => expect(inCard(card, 'mgch.card.preview')).not.toBeNull(), { timeout: 2_000 })

    await publish(daemon, endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))

    await waitFor(() => expect(screen.queryByTestId('mgch.result.image'), 'the result').not.toBeNull(), { timeout: 2_000 })
    expect(screen.queryAllByTestId('mgch.card.preview')).toEqual([])
  })
})

describe('the card for a screen reader', () => {
  it('MGCH-C-071.3 during one render the card announces each stage change and the end once, politely, and no step', async () => {
    const daemon = await openForcedReply(jobSnapshot(JOB_ID, { jobs_ahead: 1 }))
    daemon.seed(chatMediaItem('m-1'))
    const card = await findCard()
    const region = inCard(card, 'mgch.card.live_region')
    expect(region, 'the live region').not.toBeNull()
    expect(region).toHaveAttribute('aria-live', 'polite')
    const log = recordAnnouncements(card)

    try {
      await publish(daemon, jobSnapshot(JOB_ID, { jobs_ahead: 0 }))
      await publish(daemon, { ...jobSnapshot(JOB_ID), state: 'starting', stage: 'starting_backend' })
      for (let step = 1; step <= 20; step++) await publish(daemon, renderingJob(JOB_ID, step, 20, step * 5))
      await publish(daemon, { ...renderingJob(JOB_ID, 20, 20, 100), state: 'saving', stage: 'saving' })
      await publish(daemon, endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
      await waitFor(() => expect(inCard(card, 'mgch.result.image') ?? screen.queryByTestId('mgch.result.image')).not.toBeNull(), { timeout: 2_000 })
    } finally {
      log.stop()
    }

    const said = log.announcements
    const saying = (text: string | RegExp) => said.filter((a) => (typeof text === 'string' ? a.text.includes(text) : text.test(a.text)))
    expect(said.every((a) => a.politeness === 'polite'), JSON.stringify(said)).toBe(true)
    expect(saying(chatText('mgen.stage.starting_backend')), 'starting').toHaveLength(1)
    expect(saying(chatPattern('mgen.stage.rendering')), 'rendering').toHaveLength(1)
    expect(saying(chatText('mgen.stage.saving')), 'saving').toHaveLength(1)
    expect(saying(chatText('mgen.state.done')), 'the end').toHaveLength(1)
    // The queued stage may already be the region's text when the card appears, which a screen reader does not speak.
    expect(saying(chatPattern('mgen.stage.queued')).length, 'queued').toBeLessThanOrEqual(1)
    expect(said.length, JSON.stringify(said)).toBeLessThanOrEqual(5)
  })

  // The parent's job events for a ComfyUI render, as job-book.ts `publish` sends them: the stage change to rendering
  // is sent when the job's state changes, before the backend reports its first step, so it carries no step, total or
  // percent; each step then carries the whole-workflow percent (domain/percent.ts `workflowPercent`, four of the
  // default text to image graph's seven nodes done before the sampler). The real-app run of 4ad434a5 (step1.log)
  // showed this order: "Rendering, step 0 of 0" for three seconds, then steps 1 to 20 at 57 % to 71 %.
  it('MGCH-C-071.3 the rendering announcement of a ComfyUI render states a step the job reached, not step 0 of 0', async () => {
    const daemon = await openForcedReply(jobSnapshot(JOB_ID))
    daemon.seed(chatMediaItem('m-1'))
    const card = await findCard()
    const region = inCard(card, 'mgch.card.live_region') as HTMLElement
    const log = recordAnnouncements(card)
    const total = 20
    const comfyPercent = (step: number) => (100 * (4 + step / total)) / 7
    const regionDuringSteps: string[] = []

    try {
      await publish(daemon, { ...jobSnapshot(JOB_ID), state: 'starting', stage: 'starting_backend' })
      await publish(daemon, { ...jobSnapshot(JOB_ID), state: 'rendering', stage: 'rendering', step: null, total: null, percent: null })
      for (let step = 1; step <= total; step++) {
        await publish(daemon, renderingJob(JOB_ID, step, total, comfyPercent(step)))
        regionDuringSteps.push(shownText(region))
      }
      await publish(daemon, { ...renderingJob(JOB_ID, total, total, comfyPercent(total)), state: 'saving', stage: 'saving' })
      await publish(daemon, endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
      await waitFor(() => expect(inCard(card, 'mgch.result.image') ?? screen.queryByTestId('mgch.result.image')).not.toBeNull(), { timeout: 2_000 })
    } finally {
      log.stop()
    }

    const reachedSteps = Array.from({ length: total }, (_, index) => chatText('mgen.stage.rendering', { step: index + 1, total }))
    const rendering = log.announcements.filter((a) => chatPattern('mgen.stage.rendering').test(a.text))
    expect(rendering, `one rendering announcement: ${JSON.stringify(log.announcements)}`).toHaveLength(1)
    expect(reachedSteps, `the rendering announcement "${rendering[0]?.text}" names a step of the job`).toContain(rendering[0]?.text)
    expect(regionDuringSteps.filter((text) => text === chatText('mgen.stage.rendering', { step: 0, total: 0 })), 'the live region while steps 1 to 20 render').toEqual([])
  })

  it('MGCH-C-071.4 the card progress indicator exposes the whole percent 42 as its value with maximum 100', async () => {
    const daemon = await openForcedReply(jobSnapshot(JOB_ID))
    const card = await findCard()

    await publish(daemon, renderingJob(JOB_ID, 8, 20, 42.7))

    await waitFor(() => expect(progressValue(inCard(card, 'mgch.card.progress') ?? card).value).toBe(42), { timeout: 2_000 })
    expect(progressValue(inCard(card, 'mgch.card.progress') as HTMLElement)).toEqual({ value: 42, max: 100 })
    expect(screen.getAllByRole('progressbar').some((bar) => card.contains(bar)), 'a progress indicator in the card').toBe(true)
  })
})
