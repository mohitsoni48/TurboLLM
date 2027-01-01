// The two generate tools of media-generation/chat (MGCH-C-001, MGCH-C-101) and what each makes.

export const GENERATE_IMAGE = 'generate_image'
export const GENERATE_VIDEO = 'generate_video'

export type GenerateToolName = typeof GENERATE_IMAGE | typeof GENERATE_VIDEO

export const GENERATE_TOOLS: readonly GenerateToolName[] = [GENERATE_IMAGE, GENERATE_VIDEO]

export function isGenerateTool(name: string): name is GenerateToolName {
  return name === GENERATE_IMAGE || name === GENERATE_VIDEO
}
