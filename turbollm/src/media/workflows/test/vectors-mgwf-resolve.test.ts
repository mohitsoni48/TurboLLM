// mgwf_resolve over the planned domain/resolve.ts: the workflow a submission runs, whether it may run, and the copy of
// its graph with every mapped target written and nothing else (MGWF-C-065.3).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { fixtureGraph, type Graph, loadMgwfVectors, type Mapping, type Mode, mgwfCaseCriteria, mgwfVectorTestName, type WorkflowField } from './test-support/mgwf-spec'

interface FieldSettings {
  min?: number
  max?: number
  default?: number
}

interface ResolvableWorkflow {
  id: string
  mode: Mode
  kind: 'default' | 'imported'
  name: string
  version: number
  readiness: string
  graph: Graph
  mapping: Mapping
  fields: Partial<Record<WorkflowField, FieldSettings>>
}

interface Submission {
  mode: Mode
  workflow?: string
  prompt: string
  negativePrompt?: string
  inputImageName?: string
  seed?: number
  steps?: number
  width?: number
  height?: number
}

interface Refusal {
  field: string
  rule: string
  params: Record<string, string | number>
}

interface GraphWrite {
  node: string
  input: string
  value: string | number
}

type Resolution =
  | { workflow: string; version: number; ignored: WorkflowField[]; seed: number | null; steps: number | null; writes: GraphWrite[]; graph: Graph }
  | { refused: Refusal[] }

type ResolveSubmission = (request: { workflows: ResolvableWorkflow[]; active: Partial<Record<Mode, string>>; request: Submission; randomSeed: () => number }) => Resolution

interface VectorWorkflow {
  id: string
  mode: Mode
  kind: 'default' | 'imported'
  name: string
  version: number
  readiness: string
  graph: string
  mapping: Mapping
  ranges: Partial<Record<WorkflowField, [number, number]>>
  defaults: Partial<Record<WorkflowField, number>>
}

interface VectorRequest {
  workflows: VectorWorkflow[]
  active: Partial<Record<Mode, string>>
  request: { mode: Mode; workflow?: string; prompt: string; negative_prompt?: string; input_image_name?: string; seed?: number; steps?: number; width?: number; height?: number }
  random_seed: number
}

const vectors = loadMgwfVectors<VectorRequest, Record<string, unknown>>('mgwf_resolve')

function workflowOf(workflow: VectorWorkflow): ResolvableWorkflow {
  const fields: Partial<Record<WorkflowField, FieldSettings>> = {}
  for (const [field, [min, max]] of Object.entries(workflow.ranges) as [WorkflowField, [number, number]][]) fields[field] = { min, max }
  for (const [field, value] of Object.entries(workflow.defaults) as [WorkflowField, number][]) fields[field] = { ...fields[field], default: value }
  const { ranges: _ranges, defaults: _defaults, graph, ...record } = workflow
  return { ...record, graph: fixtureGraph(graph), fields }
}

function submissionOf(request: VectorRequest['request']): Submission {
  const { negative_prompt: negativePrompt, input_image_name: inputImageName, ...rest } = request
  return { ...rest, ...(negativePrompt === undefined ? {} : { negativePrompt }), ...(inputImageName === undefined ? {} : { inputImageName }) }
}

function withWrites(graph: Graph, writes: GraphWrite[]): Graph {
  const written = structuredClone(graph)
  for (const { node, input, value } of writes) written[node].inputs[input] = value
  return written
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const resolveSubmission = await seamFunction<ResolveSubmission>('media/workflows/domain/resolve.ts', 'resolveSubmission', mgwfCaseCriteria(vectors, entry))
    const input = entry.input
    const workflows = input.workflows.map(workflowOf)
    const resolution = resolveSubmission({ workflows, active: input.active, request: submissionOf(input.request), randomSeed: () => input.random_seed })
    if ('refused' in resolution) {
      assert.deepEqual(resolution, entry.expect)
      return
    }
    const { graph, writes, ...chosen } = resolution
    const keyedWrites = Object.fromEntries(writes.map(({ node, input: name, value }) => [`${node}/${name}`, value]))
    assert.deepEqual({ ...chosen, writes: keyedWrites }, entry.expect)
    const file = input.workflows.find((workflow) => workflow.id === resolution.workflow)
    assert.ok(file, `the resolution names ${resolution.workflow}, which is not one of the workflows`)
    assert.deepEqual(graph, withWrites(fixtureGraph(file.graph), writes), 'MGWF-C-065.3 the graph is the file graph with exactly the listed writes')
    assert.deepEqual(workflows.find((workflow) => workflow.id === file.id)?.graph, fixtureGraph(file.graph), 'the workflow record keeps its file graph')
  })
}
