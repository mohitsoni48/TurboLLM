import type { Engine } from '../config/config'

/** Version prefix `probeVllm` writes for the 1Cat-vLLM fork (`1cat-vllm 1.5.4+cu128`). */
export const ONECAT_VLLM_VERSION_PREFIX = '1cat-vllm '

/** True when a registered vllm-kind engine is the 1Cat-vLLM fork rather than stock vLLM.
 *  Both share kind 'vllm'; only the probed version string tells them apart. */
export function isOneCatVllm(engine: Pick<Engine, 'kind' | 'version'>): boolean {
  return engine.kind === 'vllm' && (engine.version ?? '').startsWith(ONECAT_VLLM_VERSION_PREFIX)
}
