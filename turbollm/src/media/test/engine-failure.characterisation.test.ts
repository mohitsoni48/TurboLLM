// flow:chef-engine-failures characterisation (chat-engine-fixes CHEF-C-060, CHEF-C-106): unreachable and refused
// prompts end as today, and the reason judge of CHEF-C-063 fixes its own pass and fail cases. Passes on the base and
// after the change.
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { describe, it } from 'node:test'
import { chefCases } from '../../chat/test/test-support/chef-vectors'
import { deleteAsked, deletesAsked, endOf, engineRig, imageToImage } from './test-support/engine-failure'
import { subscribed } from './test-support/jobs-daemon'
import { bootMediaDaemon, textToImage } from './test-support/media-daemon'
import { judgeRefusalReason } from './test-support/refusal-reason-judge'
import { specStrings } from './test-support/vectors'

/** A loopback port nothing listens on. */
async function silentPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

describe('flow:chef-engine-failures (characterisation)', () => {
  it("CHEF-C-060.1 a job submitted while the engine's address answers nothing fails backend_unreachable with string:mgen.error.backend_unreachable", async (t) => {
    const daemon = await bootMediaDaemon({ backend: 'comfyui', comfyui: { url: `http://127.0.0.1:${await silentPort()}` } })
    t.after(() => daemon.stop())
    const events = await subscribed(daemon)
    const answer = await daemon.client.submit(textToImage('a fox'))
    if (answer.status >= 200 && answer.status < 300) {
      const end = (await events.waitForEnd(answer.body.id)).data.end as { category?: string; reason?: string }
      assert.deepEqual(end && { category: end.category, reason: end.reason }, { category: 'backend_unreachable', reason: specStrings()['mgen.error.backend_unreachable'] })
    } else {
      const error = (answer.body as unknown as { error: { category: string; reason: string } }).error
      assert.deepEqual({ category: error.category, reason: error.reason }, { category: 'backend_unreachable', reason: specStrings()['mgen.error.backend_unreachable'] })
    }
  })

  it('CHEF-C-060.2 an image to image job whose prompt the engine refuses fails backend_failed, and the engine is asked to delete the uploaded input', async (t) => {
    const rig = await engineRig(t)
    rig.front.fault({ path: '/prompt', answer: { status: 400, body: { error: { type: 'prompt_outputs_failed_validation', message: 'invalid' }, node_errors: {} } } })
    const { body, image } = imageToImage()
    const end = await endOf(rig, body, image)
    assert.equal(end.category, 'backend_failed')
    await deleteAsked(rig)
    assert.equal(deletesAsked(rig), 1)
  })
})

describe('vector chef_refusal_reason_judge (the judge itself)', () => {
  for (const c of chefCases<{ refusal: { error_type: string; node_ids: string[] }; request_values: string[]; reason: string }, { verdict: string; violations: string[] }>('chef_refusal_reason_judge')) {
    it(`${c.id} ${c.note}`, () => {
      const verdict = judgeRefusalReason(c.input.refusal, c.input.request_values, c.input.reason)
      assert.deepEqual({ verdict: verdict.verdict, violations: [...verdict.violations].sort() }, { verdict: c.expect.verdict, violations: [...c.expect.violations].sort() })
    })
  }
})

