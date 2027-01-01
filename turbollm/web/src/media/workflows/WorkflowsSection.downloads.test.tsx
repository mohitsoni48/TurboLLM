// Downloading a default's model set from its mode row: the confirmation and its content from the daemon's offer, one
// keyed accept, the disk refusal, progress from `mgwf.download` events, the set actions, a failed and a restored
// file, and the same files in Models > Discover's Downloads panel (checks.md flow:mgwf-download-confirmation,
// -confirm-twice, -disk-guard, -download-progress, -pause-resume-cancel, -download-network-drop, -download-restart;
// SPEC-FEEDBACK SF-31). Selection by test ID only.
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { placePageMarker, shortenElementErrors } from '../../test/mgen-app'
import type { Answer } from '../../test/mgwf-fake-daemon'
import { wholePercent } from '../../test/mgen-spec-strings'
import { chatModelRow, mediaModelRow, serveDownloads } from '../../test/mgwf-ui-downloads'
import {
  COMFYUI_MODELS_FOLDER,
  downloadEvent,
  downloadOffer,
  downloadSet,
  fileLine,
  findRow,
  MODEL_HOST,
  modeName,
  normalised,
  publishDownload,
  row,
  sent,
  shownPercent,
  showsSize,
  textOf,
  withModels,
  workflowsSession,
} from '../../test/mgwf-ui-section'
import { DEFAULT_MODELS, freshCapabilities, type Mode, mgwfPattern, mgwfText, modelsMissing, type WorkflowCapabilities } from '../../test/mgwf-spec'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const session = workflowsSession()
afterEach(() => session.close())

function missingAll(mode: Mode): WorkflowCapabilities {
  const missing = modelsMissing(...DEFAULT_MODELS[mode].map((m): [string, string] => [m.name, m.folderKind]))
  return withModels(freshCapabilities({ [mode]: missing }), mode, { route: 'download' })
}

/** The section with `mode`'s whole set missing, its offer and accept scripted. */
async function sectionOffering(mode: Mode, accept: Answer = { status: 202, body: { started: DEFAULT_MODELS[mode].map((m) => m.name) } }) {
  const opened = await session.openSection({
    capabilities: missingAll(mode),
    answers: { [`GET /models/${mode}/offer`]: { status: 200, body: downloadOffer(mode) }, [`POST /models/${mode}/downloads`]: accept },
  })
  await findRow(mode)
  return opened
}

describe('model downloads from the mode row', () => {
  it('MGWF-C-020.1 MGWF-C-020.2 the confirmation lists every file with size and folder, the total and free space, the destination, source host and licence, and nothing is accepted before Accept', async () => {
    const { daemon, user } = await sectionOffering('text_to_video')
    await user.click(within(row('text_to_video')).getByTestId('mgwf.row.models_download'))
    const dialog = await screen.findByTestId('mgwf.confirm.dialog', {}, { timeout: 3_000 })
    expect(sent(daemon, 'GET', '/models/text_to_video/offer')).toHaveLength(1)
    expect(normalised(dialog.textContent)).toContain(mgwfText('mgwf.confirm.title', { mode: modeName('text_to_video') }))
    const lines = within(dialog).getAllByTestId('mgwf.confirm.file')
    expect(lines).toHaveLength(3)
    for (const [index, model] of DEFAULT_MODELS.text_to_video.entries()) {
      const line = normalised(lines[index].textContent)
      expect(line).toMatch(mgwfPattern('mgwf.confirm.file'))
      expect(line).toContain(model.name)
      expect(line).toContain(model.folderKind)
      expect(line).toMatch(/\d/)
    }
    expect(textOf(dialog, 'mgwf.confirm.total')).toMatch(mgwfPattern('mgwf.confirm.total'))
    expect(textOf(dialog, 'mgwf.confirm.destination')).toBe(mgwfText('mgwf.confirm.destination', { path: COMFYUI_MODELS_FOLDER }))
    const sources = within(dialog).getAllByTestId('mgwf.confirm.source').map((element) => normalised(element.textContent))
    expect(sources).toContain(mgwfText('mgwf.confirm.source', { host: MODEL_HOST }))
    const licences = within(dialog).getAllByTestId('mgwf.confirm.licence').map((element) => normalised(element.textContent))
    expect(licences).toContain(mgwfText('mgwf.confirm.licence', { licence: 'Apache-2.0' }))
    expect(sent(daemon, 'POST', '/models/text_to_video/downloads')).toHaveLength(0)
  })

  it('MGWF-C-020.3 MGWF-C-020.1 Cancel and Escape send no accept; Accept sends one POST carrying the offer key', async () => {
    const { daemon, user } = await sectionOffering('text_to_video')
    const openConfirmation = async () => {
      await user.click(within(row('text_to_video')).getByTestId('mgwf.row.models_download'))
      return screen.findByTestId('mgwf.confirm.dialog', {}, { timeout: 3_000 })
    }
    await user.click(within(await openConfirmation()).getByTestId('mgwf.confirm.decline'))
    await waitFor(() => expect(screen.queryByTestId('mgwf.confirm.dialog')).toBeNull())
    await openConfirmation()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('mgwf.confirm.dialog')).toBeNull())
    expect(sent(daemon, 'POST', '/models/text_to_video/downloads')).toHaveLength(0)

    await user.click(within(await openConfirmation()).getByTestId('mgwf.confirm.accept'))
    await waitFor(() => expect(sent(daemon, 'POST', '/models/text_to_video/downloads')).toHaveLength(1))
    expect(sent(daemon, 'POST', '/models/text_to_video/downloads')[0].body).toEqual({ key: 'offer-text_to_video' })
  })

  it('MGWF-C-021.3 a double activation of Download sends one accept and the confirmation closes once', async () => {
    const { daemon, user } = await sectionOffering('text_to_image')
    await user.click(within(row('text_to_image')).getByTestId('mgwf.row.models_download'))
    const dialog = await screen.findByTestId('mgwf.confirm.dialog', {}, { timeout: 3_000 })
    const presence = { shown: true, closings: 0 }
    const watcher = new MutationObserver(() => {
      const shown = document.querySelector('[data-testid="mgwf.confirm.dialog"]') !== null
      if (presence.shown && !shown) presence.closings++
      presence.shown = shown
    })
    watcher.observe(document.body, { childList: true, subtree: true })
    await user.dblClick(within(dialog).getByTestId('mgwf.confirm.accept'))
    await waitFor(() => expect(screen.queryByTestId('mgwf.confirm.dialog')).toBeNull())
    await new Promise((resolve) => setTimeout(resolve, 300))
    watcher.disconnect()
    expect(sent(daemon, 'POST', '/models/text_to_image/downloads')).toHaveLength(1)
    expect(screen.queryAllByTestId('mgwf.confirm.dialog')).toHaveLength(0)
    expect(presence.closings).toBe(1)
  })

  it('MGWF-C-022.1 an insufficient_disk refusal shows the space needed and free in mgwf.confirm.error and starts nothing', async () => {
    const refusal = { status: 409, body: { error: { code: 'mgwf.download.insufficient_disk', params: { need: 3_460_301, free: 3_460_300 } } } }
    const { daemon, user } = await sectionOffering('text_to_image', refusal)
    await user.click(within(row('text_to_image')).getByTestId('mgwf.row.models_download'))
    await user.click(within(await screen.findByTestId('mgwf.confirm.dialog', {}, { timeout: 3_000 })).getByTestId('mgwf.confirm.accept'))
    const error = await screen.findByTestId('mgwf.confirm.error', {}, { timeout: 3_000 })
    expect(normalised(error.textContent)).toMatch(mgwfPattern('mgwf.download.insufficient_disk'))
    expect(normalised(error.textContent).match(/\d+(?:[.,]\d+)?/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(sent(daemon, 'POST', '/models/text_to_image/downloads')).toHaveLength(1)
    expect(within(row('text_to_image')).queryAllByTestId('mgwf.download.file')).toHaveLength(0)
  })

  it('MGWF-C-023.1 published download events show each file with progress and speed, and the set percent changes without a reload and never goes down', async () => {
    const starting = downloadSet([fileLine('text_to_video', 0), fileLine('text_to_video', 1, { state: 'queued' }), fileLine('text_to_video', 2, { state: 'queued' })])
    const { daemon } = await session.openSection({ capabilities: withModels(missingAll('text_to_video'), 'text_to_video', { download: starting }) })
    await findRow('text_to_video')
    const marker = placePageMarker()
    const [big, encoder, vae] = DEFAULT_MODELS.text_to_video
    const events = [
      { files: [fileLine('text_to_video', 0, { received: big.bytes * 0.3 }), fileLine('text_to_video', 1, { state: 'queued' }), fileLine('text_to_video', 2, { state: 'queued' })], percent: 18 },
      { files: [fileLine('text_to_video', 0, { state: 'verified', received: big.bytes }), fileLine('text_to_video', 1, { received: encoder.bytes / 2 }), fileLine('text_to_video', 2, { state: 'queued' })], percent: 71 },
      // The encoder's source changed: it restarts from zero, and the daemon's set percent does not go down.
      { files: [fileLine('text_to_video', 0, { state: 'verified', received: big.bytes }), fileLine('text_to_video', 1, { received: 0 }), fileLine('text_to_video', 2, { state: 'queued' })], percent: 71 },
      { files: [fileLine('text_to_video', 0, { state: 'verified', received: big.bytes }), fileLine('text_to_video', 1, { received: encoder.bytes }), fileLine('text_to_video', 2, { received: vae.bytes / 2 })], percent: 93 },
    ]
    const shown: number[] = []
    for (const event of events) {
      await publishDownload(daemon, downloadEvent('text_to_video', downloadSet(event.files, 'downloading', event.percent)))
      await waitFor(() => expect(textOf(row('text_to_video'), 'mgwf.row.set_progress')).toContain(wholePercent(event.percent)), { timeout: 3_000 })
      shown.push(shownPercent(textOf(row('text_to_video'), 'mgwf.row.set_progress')))
    }
    expect(new Set(shown).size).toBeGreaterThanOrEqual(3)
    for (let index = 1; index < shown.length; index++) expect(shown[index], `sample ${index}`).toBeGreaterThanOrEqual(shown[index - 1])
    const files = within(row('text_to_video')).getAllByTestId('mgwf.download.file')
    expect(files).toHaveLength(3)
    for (const file of files) {
      expect(textOf(file, 'mgwf.download.progress')).toMatch(mgwfPattern('mgwf.download.progress'))
      expect(textOf(file, 'mgwf.download.speed')).toMatch(mgwfPattern('mgwf.download.speed'))
    }
    expect(textOf(files[2], 'mgwf.download.progress')).toContain(wholePercent(50))
    expect(marker.isConnected).toBe(true)
  })

  it('MGWF-C-023.2 each media model file of a running set is a row of the Downloads panel in Models > Discover', async () => {
    const running = downloadSet([fileLine('text_to_video', 0, { received: 1_048_576 }), fileLine('text_to_video', 1, { state: 'queued' }), fileLine('text_to_video', 2, { state: 'queued' })])
    const rows = [mediaModelRow('text_to_video', 0, { received: 1_048_576 }), mediaModelRow('text_to_video', 1, { status: 'queued' }), mediaModelRow('text_to_video', 2, { status: 'queued' })]
    const { app } = await session.openSection({ capabilities: withModels(missingAll('text_to_video'), 'text_to_video', { download: running }) }, undefined, (daemon) =>
      serveDownloads(daemon, rows),
    )
    await app.navigateTo('/models?tab=discover')
    const panel = await screen.findByTestId('downloads.panel', {}, { timeout: 5_000 })
    const items = within(panel).getAllByTestId('downloads.item').map((item) => normalised(item.textContent))
    for (const model of DEFAULT_MODELS.text_to_video) expect(items.some((item) => item.includes(model.name)), model.name).toBe(true)
    const running0 = items.find((item) => item.includes(DEFAULT_MODELS.text_to_video[0].name)) ?? ''
    expect(showsSize(running0, 1_048_576), running0).toBe(true)
    expect(showsSize(running0, DEFAULT_MODELS.text_to_video[0].bytes), running0).toBe(true)
  })

  it('SF-31 MGWF-C-070.1 a browser without config:write gets no pause, resume, cancel or discard control on a media model row of the Downloads panel', async () => {
    const rows = [mediaModelRow('text_to_video', 0, { received: 1_048_576 }), mediaModelRow('text_to_video', 1, { status: 'paused' }), chatModelRow()]
    await session.openApp({ credential: 'remote_with_media', browser: 'remote' }, '/models?tab=discover', undefined, (daemon) => serveDownloads(daemon, rows))
    const panel = await screen.findByTestId('downloads.panel', {}, { timeout: 5_000 })
    await waitFor(() => expect(within(panel).getAllByTestId('downloads.item')).toHaveLength(3), { timeout: 5_000 })
    const items = within(panel).getAllByTestId('downloads.item')
    const named = (name: string) => items.find((item) => normalised(item.textContent).includes(name)) as HTMLElement
    for (const model of DEFAULT_MODELS.text_to_video.slice(0, 2)) {
      expect(within(named(model.name)).queryAllByRole('button'), model.name).toHaveLength(0)
    }
    expect(within(named('qwen-7b-q4.gguf')).queryAllByRole('button').length).toBeGreaterThan(0)
  })

  it('MGWF-C-024.1 MGWF-C-024.2 Pause, Resume and Cancel download each POST the set action once', async () => {
    const running = downloadSet([fileLine('image_to_video', 0, { received: 1_048_576 }), ...[1, 2, 3].map((i) => fileLine('image_to_video', i, { state: 'queued' }))])
    const { daemon, user } = await session.openSection({ capabilities: withModels(missingAll('image_to_video'), 'image_to_video', { download: running }) })
    const i2v = await findRow('image_to_video')
    await user.click(within(within(i2v).getAllByTestId('mgwf.download.file')[0]).getByTestId('mgwf.download.pause'))
    await waitFor(() => expect(sent(daemon, 'POST', '/models/image_to_video/downloads/pause')).toHaveLength(1))

    const paused = downloadSet([fileLine('image_to_video', 0, { state: 'paused', received: 1_048_576 }), ...[1, 2, 3].map((i) => fileLine('image_to_video', i, { state: 'queued' }))], 'paused')
    await publishDownload(daemon, downloadEvent('image_to_video', paused))
    const resume = await within(row('image_to_video')).findByTestId('mgwf.download.resume', {}, { timeout: 3_000 })
    await user.click(resume)
    await waitFor(() => expect(sent(daemon, 'POST', '/models/image_to_video/downloads/resume')).toHaveLength(1))

    await publishDownload(daemon, downloadEvent('image_to_video', running))
    const cancel = await within(row('image_to_video')).findByTestId('mgwf.download.cancel', {}, { timeout: 3_000 })
    await user.click(cancel)
    await waitFor(() => expect(sent(daemon, 'POST', '/models/image_to_video/downloads/cancel')).toHaveLength(1))
    expect(sent(daemon, 'POST', '/models/image_to_video/downloads/pause')).toHaveLength(1)
    expect(sent(daemon, 'POST', '/models/image_to_video/downloads/resume')).toHaveLength(1)
  })

  it('MGWF-C-025.1 a file cut off by the network shows the failed network reason and Try again, which POSTs retry', async () => {
    const failed = downloadSet([fileLine('text_to_image', 0, { state: 'failed', received: 1_048_576, failure: 'network', bytesPerSec: 0 })], 'failed')
    const { daemon, user } = await session.openSection({ capabilities: withModels(missingAll('text_to_image'), 'text_to_image', { download: failed }) })
    const file = within(await findRow('text_to_image')).getByTestId('mgwf.download.file')
    expect(textOf(file, 'mgwf.download.status')).toBe(mgwfText('mgwf.download.failed', { reason: mgwfText('mgwf.download.network') }))
    await user.click(within(file).getByTestId('mgwf.download.retry'))
    await waitFor(() => expect(sent(daemon, 'POST', '/models/text_to_image/downloads/retry')).toHaveLength(1))
  })

  it('MGWF-C-025.2 files restored paused after a restart show Paused and Resume, which POSTs resume', async () => {
    const restored = downloadSet([fileLine('text_to_video', 0, { state: 'paused', received: 1_048_576, bytesPerSec: 0 }), fileLine('text_to_video', 1, { state: 'paused', bytesPerSec: 0 }), fileLine('text_to_video', 2, { state: 'paused', bytesPerSec: 0 })], 'paused')
    const { daemon, user } = await session.openSection({ capabilities: withModels(missingAll('text_to_video'), 'text_to_video', { download: restored }) })
    const files = within(await findRow('text_to_video')).getAllByTestId('mgwf.download.file')
    expect(files).toHaveLength(3)
    for (const file of files) expect(textOf(file, 'mgwf.download.status')).toBe(mgwfText('mgwf.download.paused'))
    await user.click(within(row('text_to_video')).getAllByTestId('mgwf.download.resume')[0])
    await waitFor(() => expect(sent(daemon, 'POST', '/models/text_to_video/downloads/resume')).toHaveLength(1))
  })
})
