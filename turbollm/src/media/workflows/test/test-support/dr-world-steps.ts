// Steps the defaults, readiness and availability-watch checks share on a workflow world: the capabilities read that
// must answer, a text to image job run to its end with the graph comfy-stub received for it, imports that must be
// saved, and the readings of a submitted graph (its node types, its sampler steps).
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { JobRecord } from '../../../test/test-support/contract-client'
import type { EventLog } from '../../../test/test-support/event-log'
import { textToImage } from '../../../test/test-support/media-daemon'
import { type Graph, type Mode, mgwfFixtureBytes, MODES } from './mgwf-spec'
import type { Readiness, SaveBody, WorkflowCapabilitiesAnswer, WorkflowCapabilityAnswer } from './workflow-client'
import { bootWorkflowWorld, type WorkflowWorld, type WorkflowWorldOptions } from './workflow-world'

/** Boots a workflow world that the test's teardown stops. */
export async function worldFor(t: TestContext, options: WorkflowWorldOptions = {}): Promise<WorkflowWorld> {
  const world = await bootWorkflowWorld(options)
  t.after(() => world.stop())
  return world
}

/** Reboots onto `changes` and registers the new world for teardown. */
export async function rebootFor(t: TestContext, world: WorkflowWorld, changes: Partial<WorkflowWorldOptions> = {}): Promise<WorkflowWorld> {
  const next = await world.reboot(changes)
  t.after(() => next.stop())
  return next
}

/** The capabilities read, which must answer 200. */
export async function readCapabilities(world: WorkflowWorld, what: string): Promise<WorkflowCapabilitiesAnswer> {
  const answer = await world.workflows.capabilities()
  assert.equal(answer.status, 200, `${what}: GET /api/v1/media-generation/workflows/capabilities answered ${answer.status} ${JSON.stringify(answer.body)}`)
  return answer.body
}

/** Every workflow of every mode in a read, with its mode. */
export function everyWorkflow(read: WorkflowCapabilitiesAnswer): { mode: Mode; workflow: WorkflowCapabilityAnswer }[] {
  return MODES.flatMap((mode) => (read.modes[mode]?.workflows ?? []).map((workflow) => ({ mode, workflow })))
}

/** Readiness state per workflow ID across all modes. */
export function readinessById(read: WorkflowCapabilitiesAnswer): Record<string, Readiness['state']> {
  return Object.fromEntries(everyWorkflow(read).map(({ workflow }) => [workflow.id, workflow.readiness.state]))
}

/** Imports a committed graph and saves it for `mode` under `name` with its proposal; returns the saved ID. */
export async function importGraph(
  world: WorkflowWorld,
  graphFile: string,
  body: Omit<SaveBody, 'mapping'>,
): Promise<string> {
  const saved = await world.workflows.importAndSave(mgwfFixtureBytes(`graphs/${graphFile}`), graphFile, body)
  assert.equal(saved.status, 200, `importing ${graphFile} as "${body.name}" answered ${saved.status} ${JSON.stringify(saved.body)}`)
  return saved.body.id
}

export interface FinishedJob {
  id: string
  record: JobRecord
  /** The graph comfy-stub received for this job. */
  graph: Graph
}

/** Submits a text to image job naming no workflow, waits for its end and reads its record and submitted graph. */
export async function runTextToImage(world: WorkflowWorld, events: EventLog, prompt = 'fox'): Promise<FinishedJob> {
  const promptsBefore = world.stub.prompts.length
  const answer = await world.client.submit(textToImage(prompt))
  assert.ok(answer.status < 300, `the submission answered ${answer.status} ${JSON.stringify(answer.body)}`)
  const id = answer.body.id
  const end = await events.waitForEnd(id, 30_000)
  assert.equal(end.data.state, 'done', `job ${id} ended ${JSON.stringify(end.data)}`)
  const prompts = await world.stub.waitForPrompts(promptsBefore + 1)
  const status = await world.client.status(id)
  assert.equal(status.status, 200, `the status of ${id} answered ${status.status}`)
  return { id, record: status.body.record, graph: prompts[promptsBefore].graph as Graph }
}

/** The node types a submitted graph uses. */
export function nodeTypes(graph: Graph): string[] {
  return [...new Set(Object.values(graph).map((node) => node.class_type))].sort()
}

/** The steps input of the graph's KSampler node (the test manifests have one, node 3). */
export function samplerSteps(graph: Graph): unknown {
  const sampler = Object.values(graph).find((node) => node.class_type === 'KSampler')
  assert.ok(sampler, `the graph has no KSampler: ${JSON.stringify(nodeTypes(graph))}`)
  return sampler.inputs.steps
}

/** Waits for an `mgwf.capabilities` event whose change is `change` and whose read satisfies `holds`. */
export function capabilitiesChange(
  events: EventLog,
  change: string,
  holds: (read: WorkflowCapabilitiesAnswer) => boolean,
  what: string,
  deadlineMs = 15_000,
): Promise<WorkflowCapabilitiesAnswer> {
  return events
    .waitFor(
      (e) => e.event === 'mgwf.capabilities' && e.data.change === change && holds(e.data.capabilities as WorkflowCapabilitiesAnswer),
      what,
      deadlineMs,
    )
    .then((e) => e.data.capabilities as WorkflowCapabilitiesAnswer)
}
