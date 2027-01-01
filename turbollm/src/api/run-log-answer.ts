// The auto-tune run log as a download (DLSF-RP-6): the one answer of the run log read `GET /api/v1/bench/log` and of a
// run log transfer address (downloads-safety DLSF-C-030, DLSF-C-106), so the file saved either way is the same bytes
// under the same name.
import type { Context } from 'hono'
import type { BenchRunner } from '../bench/bench'
import { err } from './http'

export const NO_BENCH_LOG_MESSAGE = 'No auto-tune log available.'

/** The run log with its `autotune-<model>-<yyyy-MM-dd>.json` name, or 404 `no_bench_log` when there is none. */
export function runLogAnswer(c: Context, bench: Pick<BenchRunner, 'getLog'>): Response {
  const log = bench.getLog()
  if (!log) return err(c, 404, 'no_bench_log', NO_BENCH_LOG_MESSAGE)
  const slug = log.modelKey.replace(/[^a-z0-9]/gi, '-').replace(/-+/g, '-').slice(0, 60)
  c.header('Content-Disposition', `attachment; filename="autotune-${slug}-${log.startedAt.slice(0, 10)}.json"`)
  return c.json(log)
}
