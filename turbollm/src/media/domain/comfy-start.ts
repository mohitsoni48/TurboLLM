// What jobs at the front of the queue do while ComfyUI does not answer (MGEN-C-003, MGEN-C-110): whether the start
// command runs, how many processes start, each job's outcome, and whether the first job waits for the start timeout.
import { canStartComfy } from './availability'
import { MGEN_LIMITS } from './values'

export interface ComfyStartSetup {
  isLocal: boolean
  startCommand: string
  workingFolder: string
  programExists: boolean
  folderExists: boolean
  answersAfterS: number | null
}

export interface ComfyStartPlan {
  startAttempts: number
  processesStarted: number
  outcomes: string[]
  waitsForStartTimeout: boolean
}

export function planComfyStart(setup: ComfyStartSetup, jobs: number): ComfyStartPlan {
  if (!canStartComfy(setup)) return everyJob(jobs, 'failed:backend_unreachable', { startAttempts: 0, processesStarted: 0 })
  if (!setup.programExists || !setup.folderExists) {
    return everyJob(jobs, 'failed:backend_start_failed', { startAttempts: 1, processesStarted: 0 })
  }
  const answersInTime = setup.answersAfterS !== null && setup.answersAfterS * 1000 <= MGEN_LIMITS.startTimeoutMs
  if (answersInTime) return everyJob(jobs, 'rendering', { startAttempts: 1, processesStarted: 1 })
  return { ...everyJob(jobs, 'failed:backend_start_failed', { startAttempts: 1, processesStarted: 1 }), waitsForStartTimeout: true }
}

function everyJob(jobs: number, outcome: string, counts: { startAttempts: number; processesStarted: number }): ComfyStartPlan {
  return { ...counts, outcomes: Array.from({ length: jobs }, () => outcome), waitsForStartTimeout: false }
}
