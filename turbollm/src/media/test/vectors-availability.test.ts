// mgen_availability over the planned domain/availability.ts: availability from configuration, health and link state,
// and whether a submission is accepted or refused with it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

interface LinkState {
  isReachable: boolean
  supportsMedia: boolean
  grantsMediaGenerate: boolean
}

type BackendSetup =
  | {
      backend: 'comfyui'
      address: string
      isLocal: boolean
      startCommand: string
      workingFolder: string
      health: 'answers' | 'silent'
      isStarting: boolean
    }
  | { backend: 'forward'; link: LinkState | null }

type AvailabilityOf = (setup: BackendSetup) => string
type SubmissionVerdict = (state: string) => string

type VectorSetup =
  | {
      backend: 'comfyui'
      address: string
      is_local: boolean
      start_command: string
      working_folder: string
      health: 'answers' | 'silent'
      is_starting?: boolean
    }
  | { backend: 'forward'; link: { is_reachable: boolean; supports_media: boolean; grants_media_generate: boolean } | null }

const vectors = loadVectors<VectorSetup, { availability: string; submission: string }>('mgen_availability')

function setupOf(input: VectorSetup): BackendSetup {
  if (input.backend === 'forward') {
    const link = input.link
    return {
      backend: 'forward',
      link: link && { isReachable: link.is_reachable, supportsMedia: link.supports_media, grantsMediaGenerate: link.grants_media_generate },
    }
  }
  return {
    backend: 'comfyui',
    address: input.address,
    isLocal: input.is_local,
    startCommand: input.start_command,
    workingFolder: input.working_folder,
    health: input.health,
    isStarting: input.is_starting ?? false,
  }
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const criteria = caseCriteria(vectors, entry)
    const availabilityOf = await seamFunction<AvailabilityOf>('media/domain/availability.ts', 'availabilityOf', criteria)
    const submissionVerdict = await seamFunction<SubmissionVerdict>('media/domain/availability.ts', 'submissionVerdict', criteria)

    const availability = availabilityOf(setupOf(entry.input))

    assert.deepEqual({ availability, submission: submissionVerdict(availability) }, entry.expect)
  })
}
