// checks.md contract:mgap-generations-submission, contract:mgap-image-answer and contract:mgap-edit-upload on the
// api-daemon: what job an image request makes, and the Image answer it gets when the job is done (MGAP-C-010,
// MGAP-C-011, MGAP-C-012, MGAP-C-013.1, MGAP-C-020, MGAP-C-022.1, MGAP-C-102, MGAP-C-103). test-backend renders at once
// unless scripted, records what it received, and writes `output-with-metadata.png` by default.
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fixtureBytes } from '../../test/test-support/vectors'
import {
  type ApiAnswer,
  type ApiWorld,
  assertRefused,
  bootApiWorld,
  dataOf,
  installWorkflow,
  jobFootprint,
  jobStatus,
  loadApiVectors,
  NEGATIVE_WINDOW_MS,
  stringPattern,
  turbollmOf,
} from './test-support/jobs-api'

const GENERATIONS = '/v1/images/generations'
const EDITS = '/v1/images/edits'

/** Sends one image request and waits for its answer. */
function generate(world: ApiWorld, body: Record<string, unknown>, client = world.loopback): Promise<ApiAnswer> {
  return client.json('POST', GENERATIONS, body).answer
}

/** The job an answered image request ran, by the job ID its `turbollm` block names. */
async function jobOf(world: ApiWorld, answer: ApiAnswer) {
  return jobStatus(world, turbollmOf(answer).job_id)
}

test('MGAP-C-010.1 a JSON generation makes one text to image job of origin api with width 768, height 512, seed 7 and the caller identity', async (t) => {
  const world = await bootApiWorld(t)
  const remote = world.remote(['media:generate'])
  const before = await jobFootprint(world)
  const answer = await generate(world, { prompt: 'a red fox', size: '768x512', seed: 7 }, remote.client)
  const { record } = await jobOf(world, answer)
  assert.equal(world.backend.accepted.length, before.accepted + 1, 'exactly one job reached the backend')
  assert.equal(record.mode, 'text_to_image')
  assert.equal(record.origin.kind, 'api')
  assert.deepEqual({ width: record.requested.width, height: record.requested.height, seed: record.requested.seed }, { width: 768, height: 512, seed: 7 })
  assert.equal(record.credential, remote.keyId, 'the job carries the remote credential identity (its key ID, SF-69)')
  const received = world.backend.accepted.at(-1)
  assert.deepEqual({ width: received?.job.resolved.width, height: received?.job.resolved.height, seed: received?.job.resolved.seed }, { width: 768, height: 512, seed: 7 })
})

test('MGAP-C-011.1 negative_prompt and steps sent as top-level fields reach the job unchanged', async (t) => {
  const world = await bootApiWorld(t)
  // The default text to image workflow takes no negative prompt, so the model names one that does.
  installWorkflow(world, 'text_to_image', 'with-negative', 'With negative')
  const store = world.daemon.deps.media?.module.workflows?.catalog.store
  const installed = store?.all().find((record) => record.id === 'with-negative')
  assert.ok(store && installed, 'the workflow is installed')
  const graph = { ...installed.graph, neg: { class_type: 'CLIPTextEncode', inputs: { text: '' } } }
  store.save({ ...installed, graph, mapping: { ...installed.mapping, negative_prompt: [['neg', 'text']] } })
  const { record } = await jobOf(world, await generate(world, { prompt: 'a red fox', negative_prompt: 'blur', steps: 30, model: 'with-negative' }))
  assert.deepEqual({ negative_prompt: record.requested.negative_prompt, steps: record.requested.steps }, { negative_prompt: 'blur', steps: 30 })
  assert.deepEqual({ negative_prompt: record.resolved.negative_prompt, steps: record.resolved.steps }, { negative_prompt: 'blur', steps: 30 })
})

test('MGAP-C-011.2 a model equal to an installed text to image workflow ID runs that workflow', async (t) => {
  const world = await bootApiWorld(t)
  installWorkflow(world, 'text_to_image', 'flux-dev', 'Flux dev')
  const answer = await generate(world, { prompt: 'a red fox', model: 'flux-dev' })
  const { record } = await jobOf(world, answer)
  assert.equal(record.requested.workflow_id, 'flux-dev')
  assert.equal((record.workflow as { id?: string } | null)?.id, 'flux-dev', 'the job ran flux-dev')
  assert.equal(turbollmOf(answer).workflow.name, 'Flux dev', 'the answer names the workflow that ran')
  assert.ok(!turbollmOf(answer).ignored_fields.includes('model'), 'model was used, so it is not ignored')
})

test('MGAP-C-011.3 model dall-e-3, or a workflow of another mode, runs the mode default and lists model as ignored', async (t) => {
  const world = await bootApiWorld(t)
  installWorkflow(world, 'text_to_video', 'wan-t2v', 'Wan text to video')
  for (const model of ['dall-e-3', 'wan-t2v']) {
    const answer = await generate(world, { prompt: 'a red fox', model })
    const { record } = await jobOf(world, answer)
    assert.equal(record.requested.workflow_id, undefined, `${model}: no workflow was asked of the parent`)
    assert.equal((record.workflow as { id?: string } | null)?.id, 'default.text_to_image', `${model}: the mode's default ran`)
    assert.ok(turbollmOf(answer).ignored_fields.includes('model'), `${model}: ignored_fields contains model`)
  }
})

test('MGAP-C-011.4 size absent or auto leaves width and height to the workflow, and the answer reports the resolved size', async (t) => {
  const world = await bootApiWorld(t)
  for (const body of [{ prompt: 'a red fox' }, { prompt: 'a red fox', size: 'auto' }]) {
    const answer = await generate(world, body)
    const { record } = await jobOf(world, answer)
    assert.equal(record.requested.width, undefined, `${JSON.stringify(body)}: no width asked`)
    assert.equal(record.requested.height, undefined, `${JSON.stringify(body)}: no height asked`)
    assert.equal(turbollmOf(answer).size, `${record.resolved.width}x${record.resolved.height}`, `${JSON.stringify(body)}: the resolved size`)
  }
})

test('MGAP-C-011.6 quality, style, background, output_format, user and other unknown fields are accepted and listed as ignored', async (t) => {
  const world = await bootApiWorld(t)
  const vectors = loadApiVectors<{ body: Record<string, unknown> }, { ignored_fields: string[] }>('mgap_request')
  for (const id of ['rq-011', 'rq-012']) {
    const entry = vectors.cases.find((c) => c.id === id)
    assert.ok(entry, `vector ${id}`)
    const answer = await generate(world, entry.input.body)
    assert.deepEqual([...turbollmOf(answer).ignored_fields].sort(), entry.expect.ignored_fields, `${id}: ignored_fields as a set`)
  }
})

test('MGAP-C-012.1 n 1 and an absent n each create exactly one job', async (t) => {
  const world = await bootApiWorld(t)
  for (const body of [{ prompt: 'a red fox', n: 1 }, { prompt: 'a red fox' }]) {
    const before = world.backend.accepted.length
    const answer = await generate(world, body)
    assert.equal(answer.status, 200, `${JSON.stringify(body)} answered ${answer.status} ${answer.text.slice(0, 200)}`)
    assert.equal(world.backend.accepted.length, before + 1, `${JSON.stringify(body)}: exactly one job`)
  }
})

test('MGAP-C-010.2 MGAP-C-010.3 MGAP-C-010.4 MGAP-C-013.1 the answer carries created, one b64_json entry per media item identical to the stored bytes, and the turbollm block', async (t) => {
  const world = await bootApiWorld(t)
  const answer = await generate(world, { prompt: 'a red fox', ignored_extra: 1, seed: 11, steps: 12 })
  const block = turbollmOf(answer)
  const { record } = await jobStatus(world, block.job_id)
  assert.equal(answer.body.created, Math.floor((record.timestamps.queued as number) / 1000), 'created is the job creation time in whole seconds')
  const data = dataOf(answer)
  assert.equal(data.length, record.media_ids.length, 'one data entry per media item')
  assert.equal(answer.body.response_format, undefined, 'no response_format in the answer')
  for (const [index, entry] of data.entries()) {
    assert.deepEqual(Object.keys(entry), ['b64_json'], `entry ${index} carries b64_json only (MGAP-C-013.1)`)
    const decoded = Buffer.from(entry.b64_json as string, 'base64')
    const stored = await world.daemon.client.mediaFile(record.media_ids[index])
    assert.ok(decoded.equals(stored.bytes), `entry ${index} decodes to the stored item`)
    assert.ok(decoded.equals(fixtureBytes('output-with-metadata.png')), `entry ${index} keeps the prompt and workflow chunks ComfyUI embedded`)
  }
  assert.deepEqual(
    { ...block, ignored_fields: [...block.ignored_fields].sort() },
    {
      job_id: record.id,
      media_ids: record.media_ids,
      mode: 'text_to_image',
      size: `${record.resolved.width}x${record.resolved.height}`,
      seed: 11,
      steps: 12,
      workflow: { name: record.workflow?.name, version: record.workflow?.version },
      ignored_fields: ['ignored_extra'],
    },
  )
})

test('MGAP-C-010.5 a workflow that writes two images answers two data entries in the job order', async (t) => {
  const two = [
    { name: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes('output-with-metadata.png') },
    { name: 'ComfyUI_00002_.png', declaredType: 'image/png', bytes: fixtureBytes('output-second.png') },
  ]
  const world = await bootApiWorld(t, { scripts: [{ outputs: two }] })
  const answer = await generate(world, { prompt: 'a red fox' })
  turbollmOf(answer)
  const data = dataOf(answer)
  assert.equal(data.length, 2, 'two data entries')
  assert.ok(Buffer.from(data[0].b64_json ?? '', 'base64').equals(two[0].bytes), 'the first is output-with-metadata.png')
  assert.ok(Buffer.from(data[1].b64_json ?? '', 'base64').equals(two[1].bytes), 'the second is output-second.png')
})

test('MGAP-C-020.1 MGAP-C-020.2 a multipart edit with one PNG makes one image to image job whose input is the upload, answered with the Image answer', async (t) => {
  const world = await bootApiWorld(t)
  const png = fixtureBytes('input-4x4.png')
  const before = world.backend.accepted.length
  const edit = await (await world.loopback.multipart(EDITS, { prompt: 'night' }, [{ field: 'image', bytes: png, filename: 'input-4x4.png' }])).answer
  const block = turbollmOf(edit)
  assert.equal(world.backend.accepted.length, before + 1, 'exactly one job')
  const received = world.backend.accepted.at(-1)
  assert.equal(received?.job.mode, 'image_to_image')
  assert.ok(Buffer.from(received?.inputs.image?.bytes ?? []).equals(png), 'the backend received the uploaded bytes unchanged')
  assert.equal(block.mode, 'image_to_image')
  assert.equal(dataOf(edit).length, block.media_ids.length, 'one data entry per media item')
  assert.equal(typeof edit.body.created, 'number')
})

test('MGAP-C-022.1 a JSON edit naming image URLs is refused invalid_content_type and no connection reaches them', async (t) => {
  const world = await bootApiWorld(t)
  const connections: string[] = []
  const listener = createServer((socket) => {
    connections.push(String(socket.remoteAddress))
    socket.destroy()
  })
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => listener.close(() => resolve())))
  const address = `http://127.0.0.1:${(listener.address() as { port: number }).port}`
  const before = await jobFootprint(world)
  const answer = await world.loopback.json('POST', EDITS, { prompt: 'night', image: `${address}/fox.png`, images: [{ image_url: `${address}/b.png` }] }).answer
  assertRefused(answer, { status: 400, code: 'invalid_content_type', type: 'invalid_request_error' }, 'the JSON edit')
  assert.match(String((answer.body.error as { message?: string }).message), stringPattern('mgap.error.invalid_content_type'))
  assert.deepEqual(await jobFootprint(world), before, 'no job was created')
  await delay(NEGATIVE_WINDOW_MS)
  assert.deepEqual(connections, [], 'nothing connected to the addresses in the body')
})
