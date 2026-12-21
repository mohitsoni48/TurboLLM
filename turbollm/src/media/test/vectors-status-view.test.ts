// mgen_status_view over the planned domain/status-view.ts: the chip and the panel from the one status shape.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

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

type StatusViewOf = (status: MediaStatus) => StatusView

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

const vectors = loadVectors<VectorStatus, VectorView>('mgen_status_view')

function vectorViewOf(view: StatusView): VectorView {
  const { chip, panel } = view
  return {
    chip: chip && { stage: chip.stage, model: chip.model, percent: chip.percent, queue_length: chip.queueLength, name: chip.name },
    panel: { running_job: panel.runningJob, model: panel.model, percent: panel.percent, gpu_held: panel.gpuHeld },
  }
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const statusView = await seamFunction<StatusViewOf>('media/domain/status-view.ts', 'statusView', caseCriteria(vectors, entry))
    const { phase, gpu_hold, stage, percent, queued, model } = entry.input

    assert.deepEqual(vectorViewOf(statusView({ phase, gpuHold: gpu_hold, stage, percent, queued, model })), entry.expect)
  })
}
