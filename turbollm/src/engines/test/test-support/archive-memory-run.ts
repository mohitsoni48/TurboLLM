// One run of measure:dlsf-archive-memory in a fresh process (started by measureInFreshProcess): sets the scenario up,
// then samples this process's resident memory every 50 ms while the daemon's route or release install handles the
// archive, and prints the run on one MEASURE_LINE. Arguments: <scenario> <archive> <expected>, where expected is the
// member's SHA-256 (release-blob) or the JSON list of files the extraction must hold (release-names).
import { join } from 'node:path'
import {
  filesUnder,
  MEASURE_LINE,
  type MeasuredRun,
  MemoryProbe,
  type MemoryScenario,
  namesUnder,
  runReleaseInstall,
  sha256OfFile,
  uploadArchive,
  uploadWorld,
} from './archive-rig'

type Outcome = Omit<MeasuredRun, 'extraBytes'>

const SCENARIOS: Record<MemoryScenario, (archive: string, expected: string) => () => Promise<Outcome>> = {
  upload: (archive) => {
    const world = uploadWorld()
    return async () => {
      const answer = await uploadArchive(world.app, archive)
      const detail = `answered ${answer.status} ${answer.code ?? ''}; installed ${[...filesUnder(world.installDir).keys()].join(', ')}`
      return answer.status === 200 && answer.found === true ? { detail } : { detail, problem: `not installed: ${JSON.stringify(answer)}` }
    }
  },
  'release-blob': (archive, expected) => async () => {
    const run = await runReleaseInstall(archive, (destination) => sha256OfFile(join(destination, 'lib', 'blob.bin')))
    if (run.error !== undefined) return { detail: `refused: ${String(run.error)}`, problem: `refused: ${String(run.error)}` }
    const detail = `lib/blob.bin sha256 ${run.inspected}`
    return run.inspected === expected ? { detail } : { detail, problem: `lib/blob.bin sha256 ${run.inspected}, expected ${expected}` }
  },
  'release-names': (archive, expected) => async () => {
    const run = await runReleaseInstall(archive, async (destination) => namesUnder(destination))
    if (run.error !== undefined) return { detail: `refused: ${String(run.error)}`, problem: `refused: ${String(run.error)}` }
    const written = JSON.stringify(run.inspected)
    return written === expected ? { detail: `wrote ${written}` } : { detail: `wrote ${written}`, problem: `wrote ${written}, expected ${expected}` }
  },
}

const [scenario, archive, expected] = process.argv.slice(2) as [MemoryScenario, string, string]
const operate = SCENARIOS[scenario](archive, expected)
const probe = new MemoryProbe()
const outcome = await operate()
const extraBytes = probe.stop()
process.stdout.write(`${MEASURE_LINE}${JSON.stringify({ extraBytes, ...outcome })}\n`)
