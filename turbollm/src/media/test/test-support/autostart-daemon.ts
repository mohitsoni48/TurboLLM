// A desktop media host on the ComfyUI backend for the autostart flows (checks.md, flow:mgen-autostart-*): the
// configured address, start command and working folder are written into Settings > ComfyUI's stored settings before
// boot (the plan's `comfyui.startCommand` and `comfyui.workingFolder`).
import { bootMediaDaemon, type MediaClock, type MediaDaemon } from './media-daemon'

export interface ComfyStartSettings {
  url: string
  startCommand: string
  workingFolder: string
  clock?: MediaClock
}

export function bootComfyHost(settings: ComfyStartSettings): Promise<MediaDaemon> {
  return bootMediaDaemon({
    backend: 'comfyui',
    clock: settings.clock,
    comfyui: { url: settings.url, startCommand: settings.startCommand, workingFolder: settings.workingFolder },
  })
}
