// The daemon start after a stop in the middle of a media generation swap (MGEN-C-060.3, MGEN-C-060.5, MGEN-C-109):
// the chat model the swap took out is loaded again with its recorded options, in place of the startup auto-load, and
// the record is cleared once that load settles.
import type { ComfyGuard } from '../engines/comfy-guard'
import type { Manager, StartOpts } from '../engines/manager'
import type { ModelRouter } from '../gateway/model-router'
import type { SwapRecord } from './queue/swap-record'

export interface SwapReloadDeps {
  manager: Pick<Manager, 'load'>
  modelRouter: Pick<ModelRouter, 'withSwapLock' | 'markPrimaryLoaded'>
  comfy: Pick<ComfyGuard, 'freeComfyUIBeforeLoad'>
  /** The boot scan, awaited first as the auto-load awaits it. */
  initialScan: Promise<unknown>
  swapRecord?: SwapRecord
}

export async function reloadSwappedModel(opts: StartOpts, d: SwapReloadDeps): Promise<void> {
  try {
    await d.initialScan
    console.log(`[media] loading ${opts.model.name} again: the daemon stopped while media generation had swapped it out.`)
    await d.modelRouter.withSwapLock(() => d.manager.load(opts, { beforeStart: () => d.comfy.freeComfyUIBeforeLoad() }))
    d.modelRouter.markPrimaryLoaded()
  } catch (error) {
    console.warn(`[media] loading the swapped-out model again failed: ${String(error)}`)
  } finally {
    d.swapRecord?.clear()
  }
}
