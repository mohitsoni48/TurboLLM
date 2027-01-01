// What the approval bar says for a generate call (MGCH-C-002): generate or edit an image, generate or animate a
// video, with the whole prompt.
import type { KeyedText } from './keyed-text'

/** The approval text of a `generate_image` or `generate_video` call, or null for any other tool. */
export function generateApprovalText(name: string, args: Record<string, unknown>): KeyedText | null {
  if (name !== 'generate_image' && name !== 'generate_video') return null
  const prompt = typeof args.prompt === 'string' ? args.prompt : ''
  const withInput = typeof args.input_image === 'string' && args.input_image !== ''
  const key = name === 'generate_video' ? (withInput ? 'mgch.tool.approval_animate' : 'mgch.tool.approval_video') : withInput ? 'mgch.tool.approval_edit' : 'mgch.tool.approval_image'
  return { key, args: { prompt } }
}
