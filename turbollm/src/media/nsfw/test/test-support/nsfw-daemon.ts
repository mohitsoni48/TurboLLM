// One booted media host for an nsfw-blur check (checks.md, "Unless a method says otherwise": desktop daemon D with the
// test backend in place of comfy-stub, the fake classifier installed, an owner subscriber on the event channel), on the
// boot seam of the plan (section 5.3: `BootOptions.media.nsfw = { install, runtime }`) and the contract calls of
// section 5.1: the setting through the existing settings routes, the verdict through the parent's media read, the
// classifier state through the media generation status. Stopped by the test's own `after` hook.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import type { Config } from '../../../../config/config'
import type { EventLog, ReceivedEvent } from '../../../test/test-support/event-log'
import { bootMediaDaemon, type MediaClock, type MediaDaemon, textToImage } from '../../../test/test-support/media-daemon'
import type { MediaFile } from '../../../test/test-support/store-fixture'
import { type RenderScript, TestBackend } from '../../../test/test-support/test-backend'
import { classifierInstall, FakeClassifier } from './fake-classifier'

export interface NsfwBootOptions {
  classifier?: FakeClassifier
  /** The classifier install directory (default: the shipped test install). */
  install?: string
  clock?: MediaClock
  /** "Blur NSFW results" on in config.json before boot (as a previous run left it). */
  blurAtBoot?: boolean
  configure?: (c: Config) => void
}

export interface NsfwWorld {
  daemon: MediaDaemon
  backend: TestBackend
  classifier: FakeClassifier
  install: string
  /** An owner subscriber on the event channel, opened before anything was made. */
  events: EventLog
}

/** The four verdict fields of a media item record (MGNB-C-102, plan section 5.1 `verdict_read`). */
export interface VerdictFields {
  nsfw_verdict: unknown
  nsfw_reason: unknown
  nsfw_classifier_version: unknown
  nsfw_judged_at: unknown
}

export async function bootNsfwDaemon(t: TestContext, opts: NsfwBootOptions = {}): Promise<NsfwWorld> {
  const backend = new TestBackend()
  const classifier = opts.classifier ?? new FakeClassifier()
  const install = opts.install ?? classifierInstall()
  const daemon = await bootMediaDaemon({
    backends: { test: backend },
    clock: opts.clock,
    nsfw: { install, runtime: classifier },
    configure: (c) => {
      if (opts.blurAtBoot) blurInConfig(c, true)
      opts.configure?.(c)
    },
  })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  await events.opened
  return { daemon, backend, classifier, install, events }
}

/** Writes the setting into a config before boot (`mediaGeneration.blurNsfw`, plan section 4). */
export function blurInConfig(c: Config, on: boolean): void {
  ;(c as unknown as { mediaGeneration: Record<string, unknown> }).mediaGeneration.blurNsfw = on
}

/** The setting change of contract call `settings_write { blur_nsfw }` as the owner; fails unless accepted. */
export async function setBlur(daemon: MediaDaemon, on: boolean): Promise<void> {
  const answer = await daemon.client.patchSettings({ mediaGeneration: { blurNsfw: on } })
  assert.equal(answer.status, 200, `turning "Blur NSFW results" ${on ? 'on' : 'off'} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
}

/** `mediaGeneration.blurNsfw` as the settings read answers it. */
export async function readBlurSetting(daemon: MediaDaemon): Promise<unknown> {
  const answer = await daemon.client.settings()
  assert.equal(answer.status, 200, `the settings read answered ${answer.status}`)
  return (answer.body as { mediaGeneration?: Record<string, unknown> }).mediaGeneration?.blurNsfw
}

/** The verdict fields of `mediaId` as the owner's media read answers them. */
export async function verdictRead(daemon: MediaDaemon, mediaId: string): Promise<VerdictFields> {
  const answer = await daemon.client.mediaRead(mediaId)
  assert.equal(answer.status, 200, `the media read of ${mediaId} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  const record = answer.body as unknown as Record<string, unknown>
  for (const field of ['nsfw_verdict', 'nsfw_reason', 'nsfw_classifier_version', 'nsfw_judged_at']) {
    assert.ok(field in record, `the media read of ${mediaId} carries no ${field} (MGNB-C-102): ${JSON.stringify(record).slice(0, 300)}`)
  }
  return {
    nsfw_verdict: record.nsfw_verdict,
    nsfw_reason: record.nsfw_reason,
    nsfw_classifier_version: record.nsfw_classifier_version,
    nsfw_judged_at: record.nsfw_judged_at,
  }
}

/** The `media.verdict` notice of `mediaId` on `events`, received or still to come. */
export function verdictNotice(events: EventLog, mediaId: string, deadlineMs = 15_000): Promise<ReceivedEvent> {
  return events.waitFor((e) => e.event === 'media.verdict' && e.data.id === mediaId, `media.verdict for ${mediaId}`, deadlineMs)
}

/** The final verdict of `mediaId`: its notice, then its media read. */
export async function finalVerdict(world: Pick<NsfwWorld, 'daemon' | 'events'>, mediaId: string, deadlineMs = 15_000): Promise<VerdictFields> {
  await verdictNotice(world.events, mediaId, deadlineMs)
  return verdictRead(world.daemon, mediaId)
}

/** The `nsfw` block of the media generation status (plan section 5.1: `{ blur, classifier: { state, count, machine,
 *  forwarded } }`). */
export async function nsfwStatus(daemon: MediaDaemon): Promise<{ blur: unknown; classifier: Record<string, unknown> }> {
  const answer = await daemon.client.generationStatus()
  assert.equal(answer.status, 200, `the media generation status answered ${answer.status}`)
  const block = (answer.body as { nsfw?: { blur: unknown; classifier: Record<string, unknown> } }).nsfw
  assert.ok(block && typeof block.classifier === 'object', `the media generation status carries no nsfw block (MGNB-C-105): ${JSON.stringify(answer.body).slice(0, 300)}`)
  return block
}

/** Runs one text to image job whose output is `output` to its end and answers its job and media item IDs. `render`
 *  scripts the rest of that job's render (previews, steps): the test backend takes one script per job. */
export async function runJob(
  world: Pick<NsfwWorld, 'daemon' | 'backend' | 'events'>,
  output: MediaFile,
  prompt = 'a red fox',
  render: Partial<RenderScript> = {},
): Promise<{ jobId: string; mediaId: string }> {
  world.backend.next({ ...render, outputs: [{ name: 'ComfyUI_00001_.png', declaredType: output.declaredType, bytes: output.bytes }] })
  const answer = await world.daemon.client.submit(textToImage(prompt, { origin: { kind: 'api', request: `nsfw-${randomUUID()}` } }))
  assert.ok(answer.status < 300, `the submission answered ${answer.status} ${JSON.stringify(answer.body)}`)
  const end = await world.events.waitForEnd(answer.body.id, 30_000)
  assert.equal(end.data.state, 'done', `the job ended ${JSON.stringify(end.data)}`)
  const mediaIds = ((end.data.end as { media_ids?: string[] } | undefined)?.media_ids ?? []) as string[]
  assert.equal(mediaIds.length, 1, `the job made one media item: ${JSON.stringify(end.data.end)}`)
  return { jobId: answer.body.id, mediaId: mediaIds[0] }
}

/** Registers `file` through the parent's media register under a fresh API origin, with `createdAt` when given. */
export async function registerItem(daemon: MediaDaemon, file: MediaFile, createdAt?: number): Promise<string> {
  const details = { origin: { kind: 'api', request: `nsfw-${randomUUID()}` }, ...(createdAt !== undefined ? { created_at: createdAt } : {}) }
  const answer = await daemon.client.register(file, details)
  assert.ok(answer.status < 300 && typeof answer.body.id === 'string', `registering ${file.filename} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  return answer.body.id
}
