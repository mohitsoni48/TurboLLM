// The name prefill, name rule and per-mode limit of an import, and the name rule of a rename (MGWF-C-040): names are
// 1 to `value:mgwf.name.max_chars` characters and unique within a mode ignoring letter case (the default's included);
// a mode keeps at most `value:mgwf.import.max_per_mode` imported workflows.
import type { Mode } from '../../domain/values'
import { MGWF_VALUES } from './values'

export type NameCheck =
  | { result: 'accepted' }
  | { result: 'refused'; message: 'mgwf.import.error.name' | 'mgwf.import.error.limit'; params: { mode: Mode; max: number } }

/** The chosen file's name without its folder and extension. */
export function prefillName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

export function checkImportName(request: { mode: Mode; name: string; namesInMode: readonly string[]; importedInMode: number }): NameCheck {
  if (request.importedInMode >= MGWF_VALUES.importMaxPerMode) {
    return { result: 'refused', message: 'mgwf.import.error.limit', params: { mode: request.mode, max: MGWF_VALUES.importMaxPerMode } }
  }
  return checkRename(request)
}

export function checkRename(request: { mode: Mode; name: string; namesInMode: readonly string[] }): NameCheck {
  const length = [...request.name].length
  const taken = new Set(request.namesInMode.map(foldCase))
  if (length >= 1 && length <= MGWF_VALUES.nameMaxChars && !taken.has(foldCase(request.name))) return { result: 'accepted' }
  return { result: 'refused', message: 'mgwf.import.error.name', params: { mode: request.mode, max: MGWF_VALUES.nameMaxChars } }
}

function foldCase(name: string): string {
  return name.toLowerCase()
}
