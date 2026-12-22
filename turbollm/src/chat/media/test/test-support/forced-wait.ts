// The swap of flow:mgch-waiting-message and its neighbours: jobs "from another chat" (submitted straight to the parent)
// hold the GPU with shares-GPU on, so the chat model is swapped out; a plain send is then held, and the held turn's
// `waiting` frames (waiting-turn.ts) say how many jobs are left or that the model is reloading.
import type { RenderScript } from '../../../../media/test/test-support/test-backend'
import { eventually } from '../../../../media/test/test-support/gpu-rig'
import type { ChatMediaRig } from './chat-media-rig'
import type { ChatTurn, TurnFrame } from './chat-turn'
import { FEATURE_DEADLINE_MS } from './forced-send'

/** Submits one job per script from another chat, each held before its first step unless the script says otherwise,
 *  and waits until the first runs and the chat model is swapped out. Returns the job IDs in queue order. */
export async function swapOutForJobs(rig: ChatMediaRig, scripts: Partial<RenderScript>[]): Promise<string[]> {
  const jobs: string[] = []
  for (const [index, script] of scripts.entries()) jobs.push(await rig.submitJob(`queued job ${index + 1}`, { holdBeforeStep: 0, ...script }))
  await rig.waitForAccepted(1)
  await rig.waitModelUnloaded()
  return jobs
}

/** Lets `jobId` run to its end once the backend has it (a queued job is accepted when the one ahead ends). */
export async function releaseToEnd(rig: ChatMediaRig, jobId: string): Promise<void> {
  await eventually(() => rig.backend.accepted.some((a) => a.job.id === jobId), `${rig.opts.criterion}: ${jobId} reached the backend`)
  rig.backend.release(jobId)
  await rig.ended(jobId)
}

/** The held turn's `waiting` frame with `count` jobs left. */
export function waitingWithCount(turn: ChatTurn, count: number, deadlineMs = FEATURE_DEADLINE_MS): Promise<TurnFrame> {
  return turn.waitFor((f) => f.event === 'waiting' && f.data.count === count, `waiting {count: ${count}}`, deadlineMs)
}

/** The held turn's `waiting` frame saying the model is reloading. */
export function waitingForReload(turn: ChatTurn, deadlineMs = FEATURE_DEADLINE_MS): Promise<TurnFrame> {
  return turn.waitFor((f) => f.event === 'waiting' && f.data.reloading === true, 'waiting {reloading: true}', deadlineMs)
}
