// What daemon-launch.ts and the Playwright side agree on: the variants, the ready line and what it reports, and the
// held auto-tune result in its persisted form (BenchRunner's bench-result.json, version 1).

export type DaemonVariant = 'finished' | 'held-result'

export const READY_LINE = 'DLSF_DAEMON'

export interface LaunchedDaemon {
  /** `http://127.0.0.1:<port>`, loopback only. */
  origin: string
  dataDir: string
  /** The scanner key of the model the auto-tune ran on. */
  modelKey: string
  /** An ordinary API key, the remote browser's credential. */
  remoteKey: string
}

const WINNING_PARAMS = { ctx: 8192, ngl: 33, nCpuMoe: 0, parallel: 1, kvTypeK: 'q8_0', flashAttn: 'on' }

/** A finished auto-tune's held result for `modelKey`, as BenchRunner writes it for the results dialog. */
export function heldResultFile(modelKey: string): Record<string, unknown> {
  const candidate = { label: 'ngl=33 kv=q8_0', params: WINNING_PARAMS, outcome: 'ok', tps: 48.5, prefillTps: 1210, ttftMs: 140, vramMb: 6120, vramAbsMb: 7020, spillMb: null }
  const tuned = { ctx: 8192, ngl: 33 }
  return {
    version: 1,
    winning: {
      modelKey,
      profile: tuned,
      saved: tuned,
      cand: candidate,
      sys: { os: 'linux', cpu: 'Test CPU', cores: 8, ramMB: 32768, gpus: [{ name: 'Test GPU 8 GB', vramMb: 8192 }] },
      engineVersion: 'test',
      engineId: '',
    },
    state: {
      modelKey,
      bestTps: 48.5,
      candidates: [candidate],
      result: { params: WINNING_PARAMS, tps: 48.5, prefillTps: 1210, ttftMs: 140, vramMb: 6120 },
    },
  }
}
