// The workspace mode control's rows (MGGL-W-001.5 to .9, MGGL-C-111): the work modes and Media share one row of equal
// segments; text classification, when the user has such a model, is a full-width row below, or the only row while it
// has taken the workspace over. When any label does not fit its share, every segment shows its icon only. Pure.

export type TextClassificationState = 'none' | 'present' | 'takeover'

export interface ModeRowInput {
  /** The control's inner width, in CSS pixels. */
  innerWidth: number
  /** The work modes before Media, in order ('chat', 'code', 'routines'). */
  segments: readonly string[]
  textClassification: TextClassificationState
  /** The width each mode's icon, gap and whole label need. */
  labelNeeds: Readonly<Record<string, number>>
}

export interface ModeSegmentLayout {
  mode: string
  width: number
  labelShown: boolean
}

export const MEDIA_MODE = 'media'
export const TEXT_CLASSIFICATION_MODE = 'text_classification'

/** The control's rows, top to bottom. */
export function modeRowLayout(input: ModeRowInput): ModeSegmentLayout[][] {
  const fullWidth = [{ mode: TEXT_CLASSIFICATION_MODE, width: input.innerWidth, labelShown: true }]
  if (input.textClassification === 'takeover') return [fullWidth]
  const rows = [workRow(input)]
  if (input.textClassification === 'present') rows.push(fullWidth)
  return rows
}

function workRow({ innerWidth, segments, labelNeeds }: ModeRowInput): ModeSegmentLayout[] {
  const modes = [...segments, MEDIA_MODE]
  const width = innerWidth / modes.length
  const labelsFit = modes.every((mode) => (labelNeeds[mode] ?? 0) <= width)
  return modes.map((mode) => ({ mode, width, labelShown: labelsFit }))
}
