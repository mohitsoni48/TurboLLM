// Field rules a submission is checked against before it is queued (MGEN-C-011, MGEN-C-103). Every offending field is
// returned together, each with the rule it broke, so the refusal can name them all at once.
import { isMode, MGEN_LIMITS, makesVideo, takesInputImage } from './values'

export interface InputImageFacts {
  /** The type sniffed from the content (domain/content-type.ts), never the declared one. */
  contentType: string
  bytes: number
  width: number
  height: number
}

export interface Submission {
  mode: string
  prompt: string
  negativePrompt?: string
  inputImage: InputImageFacts | null
  lengthS?: number
  steps?: number
  seed?: number | null
}

export interface FieldFailure {
  field: string
  rule: string
  /** A workflow rule's string key (`mgwf.rule.*`, MGWF-C-106) and the values its text is filled with. */
  code?: string
  params?: Record<string, string | number>
}

export type SubmissionVerdict = { accepted: true } | { accepted: false; category: 'invalid_input'; fields: FieldFailure[] }

/** Every rule the submission breaks, or acceptance. */
export function validateSubmission(submission: Submission): SubmissionVerdict {
  const fields = [
    ...modeFailures(submission.mode),
    ...promptFailures('prompt', submission.prompt, true),
    ...promptFailures('negative_prompt', submission.negativePrompt ?? '', false),
    ...inputImageFailures(submission),
    ...lengthFailures(submission),
    ...rangeFailures('steps', submission.steps, MGEN_LIMITS.stepsMin, MGEN_LIMITS.stepsMax),
    ...rangeFailures('seed', submission.seed ?? undefined, MGEN_LIMITS.seedMin, MGEN_LIMITS.seedMax),
  ]
  return fields.length === 0 ? { accepted: true } : { accepted: false, category: 'invalid_input', fields }
}

function modeFailures(mode: string): FieldFailure[] {
  return isMode(mode) ? [] : [{ field: 'mode', rule: 'must be text_to_image, text_to_video, image_to_image or image_to_video' }]
}

function promptFailures(field: string, text: string, required: boolean): FieldFailure[] {
  if (required && text.trim().length === 0) return [{ field, rule: 'must not be empty' }]
  if (text.length > MGEN_LIMITS.promptMaxChars) return [{ field, rule: `must be at most ${MGEN_LIMITS.promptMaxChars} characters` }]
  return []
}

function inputImageFailures(submission: Submission): FieldFailure[] {
  const image = submission.inputImage
  if (!isMode(submission.mode)) return []
  const field = 'input_image'
  if (!takesInputImage(submission.mode)) return image ? [{ field, rule: 'is not used by a text mode' }] : []
  if (!image) return [{ field, rule: 'is required for an image mode' }]
  if (!MGEN_LIMITS.inputTypes.includes(image.contentType)) return [{ field, rule: 'must be a PNG, JPEG or WebP image' }]
  if (image.bytes > MGEN_LIMITS.inputMaxBytes) return [{ field, rule: `must be at most ${MGEN_LIMITS.inputMaxBytes} bytes` }]
  if (Math.max(image.width, image.height) > MGEN_LIMITS.inputMaxSide) {
    return [{ field, rule: `must be at most ${MGEN_LIMITS.inputMaxSide} pixels on each side` }]
  }
  return []
}

function lengthFailures(submission: Submission): FieldFailure[] {
  if (!isMode(submission.mode) || !makesVideo(submission.mode)) return []
  return rangeFailures('length', submission.lengthS, MGEN_LIMITS.videoLengthMinS, MGEN_LIMITS.videoLengthMaxS)
}

function rangeFailures(field: string, value: number | undefined, min: number, max: number): FieldFailure[] {
  if (value === undefined) return []
  if (Number.isInteger(value) && value >= min && value <= max) return []
  return [{ field, rule: `must be a whole number from ${min} to ${max}` }]
}
