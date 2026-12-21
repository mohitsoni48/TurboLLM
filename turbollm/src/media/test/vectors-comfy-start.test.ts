// mgen_comfy_start over the planned domain/comfy-start.ts: what jobs at the front of the queue do while ComfyUI is
// silent, how many starts are attempted and processes started, and whether the first job waits for the start timeout.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

interface ComfyStartSetup {
  isLocal: boolean
  startCommand: string
  workingFolder: string
  programExists: boolean
  folderExists: boolean
  answersAfterS: number | null
}

interface ComfyStartPlan {
  startAttempts: number
  processesStarted: number
  outcomes: string[]
  waitsForStartTimeout: boolean
}

type PlanComfyStart = (setup: ComfyStartSetup, jobs: number) => ComfyStartPlan

interface VectorScenario {
  is_local: boolean
  start_command: string
  working_folder: string
  program_exists: boolean
  folder_exists: boolean
  answers_after_s: number | null
  jobs: number
}

interface VectorPlan {
  start_attempts: number
  processes_started: number
  outcomes: string[]
  waits_for_start_timeout: boolean
}

const vectors = loadVectors<VectorScenario, VectorPlan>('mgen_comfy_start')

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const planComfyStart = await seamFunction<PlanComfyStart>('media/domain/comfy-start.ts', 'planComfyStart', caseCriteria(vectors, entry))
    const input = entry.input
    const setup: ComfyStartSetup = {
      isLocal: input.is_local,
      startCommand: input.start_command,
      workingFolder: input.working_folder,
      programExists: input.program_exists,
      folderExists: input.folder_exists,
      answersAfterS: input.answers_after_s,
    }

    const plan = planComfyStart(setup, input.jobs)

    assert.deepEqual(
      {
        start_attempts: plan.startAttempts,
        processes_started: plan.processesStarted,
        outcomes: plan.outcomes,
        waits_for_start_timeout: plan.waitsForStartTimeout,
      },
      entry.expect,
    )
  })
}
