// The English catalogue of the `mgen.*` string keys (specs/media-generation/common.md, Strings) and the locale's number
// formats for the media generation surfaces (MGEN-C-083, MGEN-C-085, MGEN-C-114). Parent-owned text comes from these
// keys only; a shown percent is the whole number rounded down, formatted for the locale.

export const MGEN_STRINGS: Record<string, string> = {
  'mgen.setup.not_configured': "ComfyUI is not set up yet. Media generation needs it.",
  'mgen.setup.open_settings': "Open Settings > ComfyUI",
  'mgen.setup.forward_not_configured': "No TurboLLM computer is linked for media generation.",
  'mgen.setup.open_link_settings': "Open Settings > Media generation",
  'mgen.stage.queued': "Queued, {ahead} ahead",
  'mgen.stage.starting_backend': "Starting ComfyUI…",
  'mgen.stage.freeing_gpu': "Freeing the GPU (unloading {model})",
  'mgen.stage.rendering': "Rendering, step {step} of {total}",
  'mgen.stage.saving': "Saving",
  'mgen.stage.reloading': "Loading {model} again",
  'mgen.stage.reconnecting': "Reconnecting to {machine}…",
  'mgen.state.done': "Done",
  'mgen.state.cancelled': "Cancelled",
  'mgen.state.failed': "Failed: {reason}",
  'mgen.state.interrupted': "Interrupted when TurboLLM stopped",
  'mgen.chat.waiting_for_media': "Waiting for media generation to finish ({count} left)",
  'mgen.error.not_configured': "ComfyUI is not set up.",
  'mgen.error.backend_start_failed': "ComfyUI did not start. Check Settings > ComfyUI.",
  'mgen.error.backend_unreachable': "ComfyUI cannot be reached at the configured address.",
  'mgen.error.backend_failed': "ComfyUI reported an error: {detail}",
  'mgen.error.forward_unreachable': "{machine} cannot be reached.",
  'mgen.error.forward_forbidden': "{machine} does not allow media generation from this device.",
  'mgen.error.queue_full': "The generation queue is full. Try again when a job finishes.",
  'mgen.error.field_invalid': "{field}: {rule}",
  'mgen.error.output_unsupported': "The backend returned a file that is not an image or video.",
  'mgen.error.output_too_large': "The backend returned a file larger than the allowed size.",
  'mgen.error.permission_denied': "This access is not allowed to use media generation ({capability}).",
  'mgen.error.reload_failed': "{model} could not be loaded again after media generation.",
  'mgen.media.deleted': "This media was deleted",
  'mgen.media.host_unreachable': "Stored on {machine}, which cannot be reached now",
  'mgen.settings.title': "Media generation",
  'mgen.settings.backend': "Backend",
  'mgen.settings.backend_comfyui': "ComfyUI on this computer or network",
  'mgen.settings.backend_forward': "A linked TurboLLM computer",
  'mgen.settings.shares_gpu': "ComfyUI shares this computer's GPU",
  'mgen.settings.comfyui_start_command': "ComfyUI start command",
  'mgen.settings.comfyui_working_folder': "ComfyUI working folder",
  'mgen.settings.comfyui_start_hint': "When both are set and ComfyUI runs on this computer, TurboLLM runs this command in this folder to start ComfyUI when it is not running.",
  'mgen.settings.local_only': "Can be changed only on this computer",
  'mgen.status.title': "Media generation",
  'mgen.status.backend_state': "Backend: {state}",
  'mgen.status.queue_length': "{count} queued",
  'mgen.status.gpu_held': "GPU held for media generation",
  'mgen.status.comfyui_rendering': "ComfyUI rendering",
  'mgen.status.chip_label_comfyui': "Media generation: ComfyUI rendering",
  'mgen.status.chip_label': "Media generation: {stage}, {percent}, {count} queued",
  'mgen.status.open_panel': "Show media generation status",
  'mgen.status.running_job': "Now: {stage}",
  'mgen.status.idle': "Nothing queued",
  'mgen.status.linked_machine': "Media host: {machine} ({link_state})",
  'mgen.status.storage': "{count} media items, {size}",
  'mgen.notify.title_image': "Generating image",
  'mgen.notify.title_video': "Generating video",
  'mgen.notify.more_queued': "{count} more queued",
}

/** `percent` (0 to 100, fractional) as the locale shows a whole percent: rounded down, so 100 appears only once
 *  rendering has finished (MGEN-C-085). */
export function formatWholePercent(percent: number, locale: string): string {
  const whole = Math.min(100, Math.max(0, Math.floor(percent)))
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(whole / 100)
}
