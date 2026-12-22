// The job mode a generate call makes and the approval text key it shows (MGCH-C-001.2, MGCH-C-001.3, MGCH-C-002.1):
// the tool picks image or video, a non-empty `input_image` picks the input modes.
import { GENERATE_VIDEO } from './tool-names'

export type GenerateMode = 'text_to_image' | 'image_to_image' | 'text_to_video' | 'image_to_video'

export function hasInputImage(args: Record<string, unknown>): boolean {
  return typeof args.input_image === 'string' && args.input_image.trim() !== ''
}

export function generateCallMode(tool: string, args: Record<string, unknown>): GenerateMode {
  const input = hasInputImage(args)
  if (tool === GENERATE_VIDEO) return input ? 'image_to_video' : 'text_to_video'
  return input ? 'image_to_image' : 'text_to_image'
}

const APPROVAL_KEYS: Record<GenerateMode, string> = {
  text_to_image: 'mgch.tool.approval_image',
  image_to_image: 'mgch.tool.approval_edit',
  text_to_video: 'mgch.tool.approval_video',
  image_to_video: 'mgch.tool.approval_animate',
}

export function generateCallApprovalKey(tool: string, args: Record<string, unknown>): string {
  return APPROVAL_KEYS[generateCallMode(tool, args)]
}
