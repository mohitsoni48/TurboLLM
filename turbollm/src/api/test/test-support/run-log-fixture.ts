// The auto-tune fixture of checks.md ("auto-tune fixture finished"): the run log a finished auto-tune leaves on the
// BenchRunner. No seam produces a finished run without an engine and a GPU: BenchRunner fills its run log only inside
// run() (bench.ts runLogMeta, runLog, logWinner). This file is the one place a test reaches those private fields; the
// seam that should replace it is reported to the implementer (a constructor option or method that restores a finished
// run's log, as restoreHeld restores its result).
import type { BenchCandidate, BenchLog, BenchLogEntry, BenchLogWinner, BenchRunner } from '../../../bench/bench'
import type { SysInfo } from '../../../sysinfo/sysinfo'

const WINNING_PARAMS: BenchCandidate['params'] = { ctx: 8192, ngl: 33, nCpuMoe: 0, parallel: 1, kvTypeK: 'q8_0', flashAttn: 'on' }

const WINNING_CANDIDATE: BenchCandidate = {
  label: 'ngl=33 kv=q8_0',
  params: WINNING_PARAMS,
  outcome: 'ok',
  tps: 48.5,
  prefillTps: 1210,
  ttftMs: 140,
  vramMb: 6120,
  vramAbsMb: 7020,
  spillMb: null,
}

/** The finished run's log, as GET /api/v1/bench/log answers it. */
export const FINISHED_RUN_LOG: BenchLog = {
  modelKey: 'Qwen/Qwen3 8B Q4_K_M.gguf',
  startedAt: '2026-12-21T09:05:07.000Z',
  hardware: { gpus: [{ name: 'Test GPU 8 GB', vramMb: 8192 }], ramMb: 32768, os: 'linux' },
  entries: [
    { ts: '2026-12-21T09:05:08.000Z', step: 'calibrate' },
    { ts: '2026-12-21T09:06:30.000Z', step: 'measure', candidate: WINNING_CANDIDATE },
  ],
  winner: { params: WINNING_PARAMS, tps: 48.5, prefillTps: 1210, ttftMs: 140, vramMb: 6120 },
}

/** The name the run log read gives FINISHED_RUN_LOG: `autotune-<model>-<yyyy-MM-dd>.json` with the model key's
 *  non-alphanumerics as single dashes. */
export const FINISHED_RUN_LOG_NAME = 'autotune-Qwen-Qwen3-8B-Q4-K-M-gguf-2026-12-21.json'

interface RunLogFields {
  runLog: BenchLogEntry[]
  runLogMeta: { modelKey: string; startedAt: string; sys: SysInfo } | null
  logWinner: BenchLogWinner | null
}

/** Leaves `bench` as a finished auto-tune of `log` leaves it: its run log read answers `log`. */
export function recordFinishedRunLog(bench: BenchRunner, log: BenchLog = FINISHED_RUN_LOG): void {
  const sys = { os: log.hardware.os, ramMB: log.hardware.ramMb, gpus: log.hardware.gpus } as unknown as SysInfo
  const fields = bench as unknown as RunLogFields
  fields.runLogMeta = { modelKey: log.modelKey, startedAt: log.startedAt, sys }
  fields.runLog = [...log.entries]
  fields.logWinner = log.winner
}
