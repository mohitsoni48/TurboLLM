// The daemon and engine of the chat-engine-fixes engine failure checks (CHEF-C-060 to CHEF-C-063): a daemon on the
// comfy-stub behind the fault front, an image to image submission, and the job's end as a subscriber saw it.
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { ComfyFaultFront } from './comfy-fault-front'
import { ComfyStub } from './comfy-stub'
import { waitUntil } from './jobs-capture'
import { subscribed } from './jobs-daemon'
import { bootMediaDaemon, type MediaDaemon } from './media-daemon'
import { fixtureBytes } from './vectors'

/** The prompt deadline the test build asks for through the plan's `comfyDeadlines` boot seam (plan section 3.8). */
export const TEST_CALL_DEADLINE_MS = 1_500
/** How long a test waits for a job to end: well past the shortened deadline, far below the base's default ones. */
export const END_WAIT_MS = 12_000

export interface EngineRig {
  daemon: MediaDaemon
  stub: ComfyStub
  front: ComfyFaultFront
}

export async function engineRig(t: TestContext): Promise<EngineRig> {
  const stub = await new ComfyStub().start()
  const front = await new ComfyFaultFront(stub).start()
  const options = { backend: 'comfyui', comfyui: { url: front.url }, comfyDeadlines: { callDeadlineMs: TEST_CALL_DEADLINE_MS } }
  const daemon = await bootMediaDaemon(options as Parameters<typeof bootMediaDaemon>[0])
  // The front first: it lets go of a prompt it holds unanswered, which a stopping daemon would otherwise wait on.
  t.after(async () => {
    await front.stop()
    await daemon.stop()
    await stub.stop()
  })
  return { daemon, stub, front }
}

export function imageToImage(prompt = 'a red fox in snow') {
  return { body: { mode: 'image_to_image' as const, prompt, origin: { kind: 'api' as const, request: `req-${prompt}` } }, image: { bytes: fixtureBytes('input-4x4.png'), declaredType: 'image/png', filename: 'input-4x4.png' } }
}

/** Submits, then answers the job's end category and reason as a subscriber saw them. */
export async function endOf(rig: EngineRig, body: Record<string, unknown>, image?: { bytes: Uint8Array; declaredType: string; filename: string }): Promise<{ category?: string; reason?: string }> {
  const events = await subscribed(rig.daemon)
  const answer = await rig.daemon.client.submit(body as never, image as never)
  assert.ok(answer.status >= 200 && answer.status < 300, `submission answered ${answer.status} ${JSON.stringify(answer.body)}`)
  const ended = await events.waitForEnd(answer.body.id, END_WAIT_MS)
  const end = ended.data.end as { category?: string; reason?: string }
  return { category: end.category, reason: end.reason }
}

/** The deletes of uploaded inputs the engine was asked for (each faulted or not). */
export function deletesAsked(rig: EngineRig): number {
  return rig.front.seen.filter((r) => r.path === '/turbollm/input/delete').length
}

/** Waits until the engine was asked to delete an upload; the daemon asks after the job's end is published. */
export function deleteAsked(rig: EngineRig, deadlineMs = 5_000): Promise<void> {
  return waitUntil(() => deletesAsked(rig) > 0, 'the engine was asked to delete the uploaded input', deadlineMs)
}
