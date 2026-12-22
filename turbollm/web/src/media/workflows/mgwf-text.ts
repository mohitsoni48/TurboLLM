// The texts of the Workflows section from `mgwf.` keys (MGWF-C-073): mode and field names, sizes, rates and percents in
// the browser's locale (MGWF-C-073.2), and a daemon problem `{ code, params }` filled with its names translated.
import type { WorkflowField, WorkflowMode } from '@contract/media-workflows'
import { useMemo } from 'react'
import { browserLocale, formatSize, formatWholePercent, type MgenText, useMgenText } from '../mgen-strings'

export interface Problem {
  code: string
  field?: string
  params?: Record<string, unknown>
}

export interface MgwfText {
  t: MgenText
  mode(mode: string): string
  field(field: string): string
  size(bytes: number): string
  percent(percent: number): string
  /** A refusal or mapping problem as its `mgwf.` text, mode, field and size values translated. */
  problem(problem: Problem): string
}

const SIZE_PARAMS: ReadonlySet<string> = new Set(['need', 'free'])

export function useMgwfText(): MgwfText {
  const t = useMgenText()
  return useMemo(() => {
    const locale = browserLocale()
    const mode = (value: string) => t(`mgwf.mode.${value}`)
    const field = (value: string) => t(`mgwf.field.${value}`)
    const size = (bytes: number) => formatSize(bytes, locale)
    const problem = (p: Problem) => t(p.code, problemValues(p, { mode, field, size }))
    return { t, mode, field, size, percent: (value: number) => formatWholePercent(value, locale), problem }
  }, [t])
}

function problemValues(
  problem: Problem,
  names: { mode: (v: string) => string; field: (v: string) => string; size: (v: number) => string },
): Record<string, string | number> {
  const values: Record<string, string | number> = {}
  const sizes = problem.code === 'mgwf.import.error.too_large' ? new Set([...SIZE_PARAMS, 'max']) : SIZE_PARAMS
  for (const [key, value] of Object.entries(problem.params ?? {})) {
    if (key === 'mode' && typeof value === 'string') values[key] = names.mode(value)
    else if (key === 'field' && typeof value === 'string') values[key] = names.field(value)
    else if (sizes.has(key) && typeof value === 'number') values[key] = names.size(value)
    else if (typeof value === 'number' || typeof value === 'string') values[key] = value
  }
  return values
}

export const MODE_ORDER: readonly WorkflowMode[] = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']
export const FIELD_ORDER: readonly WorkflowField[] = ['prompt', 'negative_prompt', 'input_image', 'width', 'height', 'length', 'seed', 'steps']
