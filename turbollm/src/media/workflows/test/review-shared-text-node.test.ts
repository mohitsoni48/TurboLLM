// A text node that feeds both conditioning inputs (positive directly, negative through ConditioningZeroOut, as in
// Z-Image and FLUX graphs) holds the prompt: the negative prompt is never proposed for it and never written to it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Graph } from '../domain/graph'
import { proposeMapping } from '../domain/proposal'
import { type ResolvableWorkflow, resolveSubmission, type Submission } from '../domain/resolve'

const graph: Graph = {
  '1': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
  '2': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['1', 0] } },
  '3': { class_type: 'KSampler', inputs: { seed: 0, steps: 8, positive: ['1', 0], negative: ['2', 0] } },
}

function resolve(mapping: ResolvableWorkflow['mapping'], request: Partial<Submission>) {
  const workflow: ResolvableWorkflow = { id: 'w', mode: 'text_to_image', kind: 'imported', name: 'Shared', version: 1, readiness: 'ready', graph, mapping, fields: {} }
  const out = resolveSubmission({ workflows: [workflow], active: { text_to_image: 'w' }, request: { mode: 'text_to_image', prompt: 'a red boat', ...request }, randomSeed: ([low]) => low })
  if ('refused' in out) assert.fail(JSON.stringify(out.refused))
  return out
}

test('an imported graph proposes the shared text node for the prompt only', () => {
  const mapping = proposeMapping(graph, 'text_to_image')
  assert.deepEqual(mapping.prompt, [['1', 'text']])
  assert.deepEqual(mapping.negative_prompt, [])
})

test('a stored mapping naming the shared node for both keeps the prompt, with no negative prompt', () => {
  const out = resolve({ prompt: [['1', 'text']], negative_prompt: [['1', 'text']] }, {})
  assert.equal(out.graph['1'].inputs.text, 'a red boat')
  assert.deepEqual(out.ignored, [])
})

test('a requested negative prompt that only the shared node could take is reported ignored', () => {
  const out = resolve({ prompt: [['1', 'text']], negative_prompt: [['1', 'text']] }, { negativePrompt: 'fog' })
  assert.equal(out.graph['1'].inputs.text, 'a red boat')
  assert.deepEqual(out.ignored, ['negative_prompt'])
})

test('a negative prompt with a node of its own is still written there', () => {
  const own: Graph = { ...graph, '4': { class_type: 'CLIPTextEncode', inputs: { text: '' } } }
  const out = resolveSubmission({
    workflows: [{ id: 'w', mode: 'text_to_image', kind: 'imported', name: 'Own', version: 1, readiness: 'ready', graph: own, mapping: { prompt: [['1', 'text']], negative_prompt: [['1', 'text'], ['4', 'text']] }, fields: {} }],
    active: {},
    request: { mode: 'text_to_image', workflow: 'w', prompt: 'a red boat', negativePrompt: 'fog' },
    randomSeed: ([low]) => low,
  })
  if ('refused' in out) assert.fail(JSON.stringify(out.refused))
  assert.equal(out.graph['1'].inputs.text, 'a red boat')
  assert.equal(out.graph['4'].inputs.text, 'fog')
})
