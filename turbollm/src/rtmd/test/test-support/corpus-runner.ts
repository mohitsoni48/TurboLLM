// Records a corpus on the base commit and replays it on the candidate: the same cases, in the same order, on the same
// kind of daemon. Cases share one daemon unless marked `fresh`, which boot their own. Recording runs only with
// RTMD_RECORD=1 (the corpus files are committed; recording again is how the base hash in corpus/base.json moves).
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { type CaseDefinition, type CaseWorld, environmentOf, judgeReplay, judgingAsBase, readCorpus, type RecordedCase, runCase, writeCorpus } from './corpus'
import type { Answer, ReplayVerdict } from './judges'
import { Fixtures } from './fixtures'
import { RtmdDaemon } from './rtmd-daemon'
import { ScriptedCodeRunner } from './scripted-code-runner'

export function recording(): boolean {
  return process.env.RTMD_RECORD === '1'
}

export type WorldMaker = (t: TestContext) => Promise<CaseWorld>

/** A daemon of the Harness with its fixtures: the world a chat or External Chat API case runs in. */
export async function chatWorld(t: TestContext): Promise<CaseWorld> {
  const rtmd = await RtmdDaemon.boot(t)
  const code = new ScriptedCodeRunner()
  rtmd.scriptCodeRunner(code.runner)
  return { rtmd, fx: new Fixtures(rtmd), code }
}

/** Each case's answer on a daemon of this checkout, in order, with the daemon's environment texts. */
async function answersOf(t: TestContext, cases: CaseDefinition[], worldFor: WorldMaker, each: (definition: CaseDefinition, outcome: Awaited<ReturnType<typeof runCase>>, environment: Record<string, string>) => void): Promise<void> {
  const shared = await worldFor(t)
  for (const definition of cases) {
    const world = definition.fresh ? await worldFor(t) : shared
    const outcome = await runCase(world, definition)
    each(definition, outcome, environmentOf(world))
    if (definition.fresh) await world.rtmd.stop()
  }
}

/** Records `cases` as corpus `name` (RTMD_RECORD=1 only). */
export async function recordCorpus(t: TestContext, name: string, cases: CaseDefinition[], worldFor: WorldMaker = chatWorld): Promise<void> {
  const recorded: RecordedCase[] = []
  await answersOf(t, cases, worldFor, (definition, outcome, environment) => {
    recorded.push({
      id: definition.id,
      group: definition.group,
      criteria: definition.criteria,
      route: definition.route,
      caller: outcome.caller,
      request: outcome.request,
      answer: outcome.answer,
      changedBy: definition.changedBy ?? [],
      malformed: definition.malformed ?? null,
      environment,
    })
  })
  writeCorpus({ corpus: name, cases: recorded })
}

export interface ReplayResult {
  definition: CaseDefinition
  recorded: RecordedCase | undefined
  replayed: Answer
  environment: Record<string, string>
  verdict: ReplayVerdict | null
}

/** Cases whose recorded answer describes the machine it was recorded on (the installed shells), a Mac. */
const RECORDED_MAC_ONLY = new Set(['cd-shells', 'cd-agents'])
const replaysHere = (definition: CaseDefinition): boolean => process.platform === 'darwin' || !RECORDED_MAC_ONLY.has(definition.id)

/** Replays corpus `name`: each case's recorded and replayed answers and the judge's verdict (null when not recorded). */
export async function replayResults(t: TestContext, name: string, cases: CaseDefinition[], asBase = judgingAsBase(), worldFor: WorldMaker = chatWorld): Promise<ReplayResult[]> {
  const byId = new Map(readCorpus(name).cases.map((recorded) => [recorded.id, recorded]))
  const results: ReplayResult[] = []
  await answersOf(t, cases.filter(replaysHere), worldFor, (definition, outcome, environment) => {
    const recorded = byId.get(definition.id)
    results.push({ definition, recorded, replayed: outcome.answer, environment, verdict: recorded ? judgeReplay(recorded, outcome.answer, environment, asBase) : null })
  })
  return results
}

/** Replays corpus `name` and judges every case; one failure line per case whose verdict is fail. */
export async function replayCorpus(t: TestContext, name: string, cases: CaseDefinition[], worldFor: WorldMaker = chatWorld): Promise<Map<string, string>> {
  const failures = new Map<string, string>()
  for (const { definition, verdict } of await replayResults(t, name, cases, judgingAsBase(), worldFor)) {
    if (!verdict) failures.set(definition.id, `${definition.id}: not in the recorded corpus ${name}`)
    else if (verdict.verdict === 'fail') failures.set(definition.id, `${definition.id} (${definition.criteria.join(' ')}): ${verdict.reason} ${verdict.differences.slice(0, 4).join('; ')}`)
  }
  for (const recorded of readCorpus(name).cases) if (!cases.some((definition) => definition.id === recorded.id)) failures.set(recorded.id, `${recorded.id}: recorded but no longer defined`)
  return failures
}

/** The replay's failures for the cases evidencing `criterion`. */
export function failuresFor(failures: Map<string, string>, cases: CaseDefinition[], criterion: string): string[] {
  return cases.filter((definition) => definition.criteria.includes(criterion)).flatMap((definition) => (failures.has(definition.id) ? [failures.get(definition.id) as string] : []))
}

export function assertCovered(cases: CaseDefinition[], criterion: string): void {
  assert.ok(cases.some((definition) => definition.criteria.includes(criterion)), `no corpus case evidences ${criterion}`)
}

/** The record test (RTMD_RECORD=1) and the replay test of corpus `name`, with one subtest per criterion over the cases
 *  that evidence it. */
export function corpusTests(flow: string, name: string, cases: CaseDefinition[], criteria: string[]): void {
  test(`record the ${name} corpus on the base commit (RTMD_RECORD=1)`, { skip: !recording() }, async (t) => {
    await recordCorpus(t, name, cases)
  })
  test(`${flow}: replay of the ${name} corpus recorded on the base commit`, { skip: recording() }, async (t) => {
    const failures = await replayCorpus(t, name, cases)
    for (const criterion of criteria) {
      await t.test(`${criterion} ${flow}: every ${name} case evidencing ${criterion} replays as recorded on the base commit`, () => {
        assertCovered(cases, criterion)
        assert.deepEqual(failuresFor(failures, cases, criterion), [])
      })
    }
  })
}
