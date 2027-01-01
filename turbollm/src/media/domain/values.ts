// The feature-local values of common.md's Values table (`value:mgen.*`), the one place the media module reads them.

export const MGEN_LIMITS = {
  queueMaxJobs: 50,
  startTimeoutMs: 120_000,
  previewMaxPerSecond: 2,
  inputMaxBytes: 26_214_400,
  inputMaxSide: 8192,
  inputTypes: ['image/png', 'image/jpeg', 'image/webp'] as readonly string[],
  videoLengthMinS: 1,
  videoLengthMaxS: 30,
  stepsMin: 1,
  stepsMax: 150,
  seedMin: 0,
  seedMax: 4_294_967_295,
  promptMaxChars: 8000,
  mediaMaxBytes: 2_147_483_648,
  failureDetailMaxChars: 500,
} as const

export const MODES = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video'] as const
export type Mode = (typeof MODES)[number]

export function isMode(value: unknown): value is Mode {
  return typeof value === 'string' && (MODES as readonly string[]).includes(value)
}

export function takesInputImage(mode: Mode): boolean {
  return mode === 'image_to_image' || mode === 'image_to_video'
}

export function makesVideo(mode: Mode): boolean {
  return mode === 'text_to_video' || mode === 'image_to_video'
}
