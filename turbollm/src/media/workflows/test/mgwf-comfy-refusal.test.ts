// SB-11 (plan, Suspected bugs; the owner chose to fix it in this build): a prompt ComfyUI answers and refuses ends the
// job as a backend failure, not as an unreachable backend (MGEN-C-014), and the input image TurboLLM uploaded for it
// is removed (MGEN-C-082). Becomes routine once a workflow accepted while `not_checked` (MGWF-C-012.2) reaches a
// ComfyUI that lacks one of its models.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asInput } from '../../test/test-support/jobs-images'
import { waitUntil } from '../../test/test-support/jobs-capture'
import { fixtureBytes } from '../../test/test-support/vectors'
import { apiOrigin, bootWorld } from './test-support/is-workflow-jobs'

const VALIDATION_REFUSAL = {
  status: 400,
  body: {
    error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation', details: '', extra_info: {} },
    node_errors: { '4': { errors: [{ type: 'value_not_in_list', message: 'Value not in list', details: 'ckpt_name' }], class_type: 'CheckpointLoaderSimple' } },
  },
}

/** The image name of the refused prompt's image loader, as the daemon wrote it from comfy-stub's upload answer. */
function uploadedName(prompt: Record<string, { class_type?: string; inputs?: { image?: unknown } }>): string {
  const loader = Object.values(prompt).find((node) => node.class_type === 'LoadImage')
  assert.ok(loader, `the refused prompt has an image loader: ${JSON.stringify(prompt).slice(0, 300)}`)
  return String(loader.inputs?.image)
}

test('SB-11 an image to image prompt ComfyUI refuses with 400 ends the job failed with backend_failed, not backend_unreachable, and the uploaded input is deleted', async (t) => {
  const w = await bootWorld(t)
  const events = w.subscribe()
  await events.opened
  w.stub.refuseNextPrompt(VALIDATION_REFUSAL)
  const image = asInput(fixtureBytes('input-4x4.png'), 'input-4x4.png', 'image/png')
  const answer = await w.client.submit({ mode: 'image_to_image', prompt: 'night', origin: apiOrigin('sb-11') }, image)
  assert.ok(answer.status < 300, `the job was accepted: ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  const end = await events.waitForEnd(answer.body.id, 30_000)
  const refusedPrompt = w.stub.requestsTo('/prompt').find((r) => r.method === 'POST')
  assert.ok(refusedPrompt, 'comfy-stub received the prompt it refused')
  assert.equal(w.stub.prompts.length, 0, 'comfy-stub queued nothing')
  const ended = end.data.end as { category?: string }
  assert.deepEqual({ state: end.data.state, category: ended.category }, { state: 'failed', category: 'backend_failed' }, 'ComfyUI answered, so the failure is the backend’s, not the address')

  const name = uploadedName((refusedPrompt.body as { prompt: Record<string, { class_type?: string; inputs?: { image?: unknown } }> }).prompt)
  await waitUntil(
    () => w.stub.requestsTo('/turbollm/input/delete').some((r) => (r.body as { filename?: string } | null)?.filename === name),
    `POST /turbollm/input/delete for ${name}`,
  )
  assert.equal(w.stub.inputFiles.has(name), false, 'the upload is gone from ComfyUI’s input folder')
})
