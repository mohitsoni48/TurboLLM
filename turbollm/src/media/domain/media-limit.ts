// The one per-file limit, `value:mgen.media.max_bytes`, for backend outputs and registered files alike (MGEN-C-051,
// MGEN-C-055).
import { MGEN_LIMITS } from './values'

export interface MediaSizeVerdict {
  accepted: boolean
  failure: null | 'output_too_large' | 'refused'
}

export function checkMediaSize(purpose: 'output' | 'register', bytes: number): MediaSizeVerdict {
  if (bytes <= MGEN_LIMITS.mediaMaxBytes) return { accepted: true, failure: null }
  return { accepted: false, failure: purpose === 'output' ? 'output_too_large' : 'refused' }
}
