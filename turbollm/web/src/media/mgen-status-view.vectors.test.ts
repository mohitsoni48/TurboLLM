// mgen_status_view over the planned web/src/media/mgen-status-view.ts: the same chip and panel rules as the daemon's
// domain/status-view.ts, checked against the same vector file.
import { describe, expect, it } from 'vitest'
import { caseCriteria, loadVectors, vectorTestName } from '../test/mgen-vectors'

interface MediaStatus {
  phase: 'idle' | 'running' | 'reloading'
  gpuHold: 'none' | 'queue' | 'gate_node' | 'both'
  stage: string | null
  percent: number | null
  queued: number
  model: string | null
}

interface StatusView {
  chip: null | { stage: string; model: string | null; percent: number | null; queueLength: number | null; name: string }
  panel: { runningJob: string; model: string | null; percent: number | null; gpuHeld: boolean }
}

interface VectorStatus {
  phase: MediaStatus['phase']
  gpu_hold: MediaStatus['gpuHold']
  stage: string | null
  percent: number | null
  queued: number
  model: string | null
}

interface VectorView {
  chip: null | { stage: string; model: string | null; percent: number | null; queue_length: number | null; name: string }
  panel: { running_job: string; model: string | null; percent: number | null; gpu_held: boolean }
}

const PLANNED_MODULES = import.meta.glob<{ statusView?: (status: MediaStatus) => StatusView }>('./mgen-status-view.ts')
const vectors = loadVectors<VectorStatus, VectorView>('mgen_status_view')

async function plannedStatusView(criteria: string): Promise<(status: MediaStatus) => StatusView> {
  const load = PLANNED_MODULES['./mgen-status-view.ts']
  expect(load, `${criteria}: the planned seam web/src/media/mgen-status-view.ts is missing`).toBeDefined()
  const { statusView } = await load()
  expect(statusView, `${criteria}: web/src/media/mgen-status-view.ts has no exported function statusView`).toBeTypeOf('function')
  return statusView as (status: MediaStatus) => StatusView
}

function vectorViewOf(view: StatusView): VectorView {
  const { chip, panel } = view
  return {
    chip: chip && { stage: chip.stage, model: chip.model, percent: chip.percent, queue_length: chip.queueLength, name: chip.name },
    panel: { running_job: panel.runningJob, model: panel.model, percent: panel.percent, gpu_held: panel.gpuHeld },
  }
}

describe('mgen_status_view (web)', () => {
  for (const entry of vectors.cases) {
    it(vectorTestName(vectors, entry), async () => {
      const statusView = await plannedStatusView(caseCriteria(vectors, entry))
      const { phase, gpu_hold, stage, percent, queued, model } = entry.input

      expect(vectorViewOf(statusView({ phase, gpuHold: gpu_hold, stage, percent, queued, model }))).toEqual(entry.expect)
    })
  }
})
