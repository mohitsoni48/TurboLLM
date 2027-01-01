// contract:chef-unmapped-recorded and contract:chef-engine-graph-from-workflow (CHEF-C-070.1, CHEF-C-071.1,
// CHEF-C-107): through a manifest workflow made ready on comfy-stub, a negative prompt the workflow leaves unmapped is
// recorded as ignored and the job runs, and the prompt comfy-stub receives is the workflow's graph with the job's
// mapped values set and nothing else changed. Characterisation: passes on the base and after the boot-time workflow
// list and the built-in graph are removed.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bootWorld, jobRecord, submitToStub } from '../workflows/test/test-support/is-workflow-jobs'
import { fixtureManifest, type Graph, manifestEntry } from '../workflows/test/test-support/mgwf-spec'
import { NO_NEGATIVE, noNegativeManifest } from './test-support/no-negative-workflow'

describe('contract:chef-unmapped-recorded and contract:chef-engine-graph-from-workflow (characterisation)', () => {
  it('CHEF-C-070.1 a job with a negative prompt on a manifest workflow that leaves it unmapped ends done, lists negative_prompt as ignored and names the workflow and version', async (t) => {
    const w = await bootWorld(t, { manifest: noNegativeManifest() })
    const events = w.subscribe()
    const job = await submitToStub(w, { mode: 'text_to_image', prompt: 'a fox', negative_prompt: 'smudged watercolour' })
    const end = await events.waitForEnd(job.id, 30_000)
    events.close()

    assert.equal(end.data.state, 'done', `the job ended ${JSON.stringify(end.data).slice(0, 300)}`)
    const record = await jobRecord(w, job.id)
    assert.ok(record.ignored_fields.includes('negative_prompt'), `negative_prompt is ignored: ${JSON.stringify(record.ignored_fields)}`)
    assert.deepEqual({ name: record.workflow?.name, version: record.workflow?.version }, { name: NO_NEGATIVE.name, version: String(NO_NEGATIVE.version) })
    assert.ok(!JSON.stringify(job.graph).includes('smudged watercolour'), 'the graph comfy-stub ran holds no ignored negative prompt')
  })

  it("CHEF-C-071.1 the prompt comfy-stub receives for a text to image job equals its workflow's graph with the job's mapped values set", async (t) => {
    const w = await bootWorld(t)
    const entry = manifestEntry(fixtureManifest('manifest-v1.json'), 'text_to_image')

    const job = await submitToStub(w, { mode: 'text_to_image', prompt: 'a fox', seed: 7, steps: 12, width: 512, height: 512 })

    const expected = structuredClone(entry.graph) as Graph
    const set = (field: keyof typeof entry.mapping, value: unknown) => {
      for (const [node, input] of entry.mapping[field] ?? []) expected[node].inputs[input] = value
    }
    set('prompt', 'a fox')
    set('seed', 7)
    set('steps', 12)
    set('width', 512)
    set('height', 512)
    set('negative_prompt', job.record.resolved.negative_prompt ?? '')
    assert.deepEqual(job.graph, expected)
  })
})
