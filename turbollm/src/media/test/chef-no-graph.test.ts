// contract:chef-no-graph-fails (CHEF-C-071.3, CHEF-C-107): the ComfyUI backend runs only the graph a job's workflow
// fixed on it. A job handed to it with no graph fails backend_failed through the backend's own failure event, before
// any upload or prompt. Seam (plan section 3.9): the job is handed straight to `ComfyBackend.accept(job, inputs, null)`,
// since no resolver of the daemon hands the local backend a job without a graph. The base builds its built-in graph
// (comfyui-graph.ts) and sends it, so this fails there.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { BackendEvent } from '../backend/contract'
import { ComfyBackend } from '../backend/comfyui/comfyui-backend'
import { ComfyLauncher } from '../backend/comfyui/comfy-launcher'
import { systemClock } from '../clock'
import { ComfyStub } from './test-support/comfy-stub'
import { fixtureBytes } from './test-support/vectors'

describe('contract:chef-no-graph-fails', () => {
  for (const withInput of [false, true]) {
    it(`CHEF-C-071.3 ${withInput ? 'an image to image' : 'a text to image'} job reaching the local engine with no graph fixed on it fails backend_failed and sends the engine no prompt and no upload`, async (t) => {
      const stub = await new ComfyStub().start()
      const backend = new ComfyBackend(() => ({ url: stub.url, sharesGpu: false, startCommand: '', workingFolder: '' }), new ComfyLauncher(systemClock))
      t.after(async () => {
        backend.close()
        await stub.stop()
      })
      const events: BackendEvent[] = []
      backend.subscribe((event) => events.push(event))
      const job = { id: 'chef-no-graph', mode: withInput ? ('image_to_image' as const) : ('text_to_image' as const), resolved: { prompt: 'a fox', seed: 7, steps: 4, width: 64, height: 64 } }
      const inputs = withInput ? { image: { bytes: fixtureBytes('input-4x4.png'), type: 'image/png' } } : {}

      await backend.accept(job, inputs, null)
      await new Promise((resolve) => setImmediate(resolve))

      assert.deepEqual(stub.requestsTo('/prompt').map((r) => r.method).filter((m) => m === 'POST'), [], 'the engine received no prompt')
      assert.deepEqual(stub.requestsTo('/upload/image'), [], 'the engine received no upload')
      const failure = events.find((e) => e.jobId === job.id && e.type === 'failure') as (BackendEvent & { category?: string }) | undefined
      assert.equal(failure?.category, 'backend_failed', `the backend failed the job: ${JSON.stringify(events)}`)
    })
  }
})
