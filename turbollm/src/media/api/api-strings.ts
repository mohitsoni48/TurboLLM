// The media API's Strings table (specs/media-generation/api/common.md, English only) and the two parent strings the
// parent's own table does not carry. Every other parent string comes from media/strings.ts.
import { fillString } from '../strings'

const API_STRINGS: Record<string, string> = {
  'mgap.error.unsupported_parameter': "{param} is not supported by TurboLLM's media API.",
  'mgap.error.n_unsupported': 'Only n=1 is supported.',
  'mgap.error.invalid_content_type': 'This endpoint needs a {expected} request body.',
  'mgap.error.invalid_size': 'size must be WIDTHxHEIGHT (for example 1024x768) or auto.',
  'mgap.error.invalid_response_format': 'response_format must be b64_json or url.',
  'mgap.error.not_found': 'No video with ID {id}.',
  'mgap.error.video_not_ready': 'Video {id} is {status}; its content is available once it is completed.',
  'mgap.error.cancelled': 'The generation was cancelled.',
  'mgap.error.method_not_allowed': '{path} does not accept {method}.',
  'mgap.error.idempotency_key': 'Idempotency-Key must be 1 to {max} printable characters.',
  'mgap.error.no_endpoint': 'This server has no endpoint {method} {path}.',
  'mgen.setup.open_settings': 'Open Settings > ComfyUI',
  'mgen.state.interrupted': 'Interrupted when TurboLLM stopped',
}

/** The English text of `key` with its `{name}` placeholders filled. */
export function apiString(key: string, values: Record<string, string | number> = {}): string {
  const template = API_STRINGS[key]
  if (template === undefined) return fillString(key, values)
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (values[name] === undefined ? whole : String(values[name])))
}
