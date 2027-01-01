// The English catalogue of the `mgen.*` string keys (specs/media-generation/common.md, Strings) and the locale's number
// formats for the media generation surfaces (MGEN-C-083, MGEN-C-085, MGEN-C-114). Parent-owned text comes from these
// keys only; a shown percent is the whole number rounded down, formatted for the locale. A catalogue for another
// language is given through MgenStringsProvider; `useMgenText` fills a key's placeholders.
import { createContext, createElement, type ReactNode, useCallback, useContext } from 'react'
import { CHEF_STRINGS } from '../screens/chat/chef-strings'
import { MGWF_STRINGS } from './workflows/mgwf-strings'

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
  'mgen.reload.load_again': "Load {model} again",
  'mgen.reload.dismiss': "Dismiss",
  'mgen.engine.reload_pending': "Paused for media",
  'mgen.composer.reload_pending': "While the image renders the chat model is unloaded. It loads again when the render ends.",
  'mgen.media.deleted': "This media was deleted",
  'mgen.media.host_unreachable': "Stored on {machine}, which cannot be reached now",
  'mgen.settings.title': "Media generation",
  'mgen.settings.backend': "Backend",
  'mgen.settings.backend_comfyui': "ComfyUI on this computer or network",
  'mgen.settings.backend_forward': "A linked TurboLLM computer",
  'mgen.settings.backend_line': "Backend: {backend}",
  'mgen.settings.modes_line': "Can make: {modes}",
  'mgen.settings.shares_gpu': "ComfyUI shares this computer's GPU",
  'mgen.settings.shares_gpu_hint': "TurboLLM unloads the chat model while ComfyUI renders and loads it again afterwards.",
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
  // Provisional keys the surfaces need and common.md's table does not have yet (SPEC-FEEDBACK SF-12): the names of
  // the modes Settings > Media generation lists (MGEN-C-001.2) and the status panel's close control (MGEN-C-084).
  'mgen.mode.text_to_image': "Text to image",
  'mgen.mode.text_to_video': "Text to video",
  'mgen.mode.image_to_image': "Image to image",
  'mgen.mode.image_to_video': "Image to video",
  'mgen.status.close': "Close",
}

/** `percent` (0 to 100, fractional) as the locale shows a whole percent: rounded down, so 100 appears only once
 *  rendering has finished (MGEN-C-085). */
export function formatWholePercent(percent: number, locale: string): string {
  const whole = Math.min(100, Math.max(0, Math.floor(percent)))
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(whole / 100)
}

/** A size in bytes as the locale shows it: decimal kB, MB or GB with at most one decimal (MGEN-C-083.2). */
export function formatSize(bytes: number, locale: string): string {
  const units = [
    ['gigabyte', 1e9],
    ['megabyte', 1e6],
  ] as const
  const [unit, scale] = units.find(([, size]) => bytes >= size) ?? ['kilobyte', 1e3]
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(bytes / scale)
}

/** A count as the locale shows it. */
export function formatCount(count: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(count)
}

/** The browser's locale, which every number on the media generation surfaces follows. */
export function browserLocale(): string {
  return navigator.language || 'en-US'
}

const MgenCatalogueContext = createContext<Record<string, string>>(MGEN_STRINGS)

/** Gives the media generation surfaces below it another catalogue of the `mgen.*` keys (a translation). */
export function MgenStringsProvider({ catalogue, children }: { catalogue: Record<string, string>; children: ReactNode }) {
  return createElement(MgenCatalogueContext.Provider, { value: catalogue }, children)
}

export type MgenText = (key: string, values?: Record<string, string | number>) => string

/** Fills `{placeholders}` of `template` with `values`; a placeholder with no value stays as it is. */
export function fillTemplate(template: string, values: Record<string, string | number> = {}): string {
  return template.replace(/\{([a-z_]+)\}/g, (whole, name: string) => (values[name] === undefined ? whole : String(values[name])))
}

/** The text of a key in the catalogue in force, its placeholders filled; the English text (of `mgen.`, of
 *  media-generation/workflows' `mgwf.` or of chat-engine-fixes' `chef.` keys) when the catalogue lacks the key. */
export function useMgenText(): MgenText {
  const catalogue = useContext(MgenCatalogueContext)
  return useCallback((key, values) => fillTemplate(catalogue[key] ?? MGEN_STRINGS[key] ?? MGWF_STRINGS[key] ?? CHEF_STRINGS[key] ?? key, values), [catalogue])
}
