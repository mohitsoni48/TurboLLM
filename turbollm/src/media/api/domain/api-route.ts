// Which media API endpoint a /v1 request names (MGAP-C-001, MGAP-C-002): pure, so the gateway's dispatcher, the auth
// capability table and the vector tests read one answer.

export type MediaApiEndpoint =
  | 'images.generations'
  | 'images.edits'
  | 'videos.create'
  | 'videos.list'
  | 'videos.retrieve'
  | 'videos.content'
  | 'videos.delete'

export type MediaApiRoute =
  | { endpoint: MediaApiEndpoint; videoId?: string }
  | { refusal: 'method_not_allowed' | 'not_found' }
  | null

/** The endpoints of each exact path shape, by method. */
const IMAGE_PATHS: Record<string, Record<string, MediaApiEndpoint>> = {
  '/v1/images/generations': { POST: 'images.generations' },
  '/v1/images/edits': { POST: 'images.edits' },
}
const VIDEOS: Record<string, MediaApiEndpoint> = { POST: 'videos.create', GET: 'videos.list' }
const VIDEO: Record<string, MediaApiEndpoint> = { GET: 'videos.retrieve', DELETE: 'videos.delete' }
const VIDEO_CONTENT: Record<string, MediaApiEndpoint> = { GET: 'videos.content' }

/** A path under the media API's prefixes: /v1/images/... and /v1/videos[/...]. */
export function isMediaApiPath(path: string): boolean {
  return path === '/v1/images' || path.startsWith('/v1/images/') || path === '/v1/videos' || path.startsWith('/v1/videos/')
}

/** One trailing slash is forgiven (rt-008, rt-009); an empty segment anywhere else is not (rt-015). */
function trimmed(path: string): string {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
}

function answer(methods: Record<string, MediaApiEndpoint>, method: string, videoId?: string): MediaApiRoute {
  const endpoint = methods[method.toUpperCase()]
  if (!endpoint) return { refusal: 'method_not_allowed' }
  return videoId === undefined ? { endpoint } : { endpoint, videoId }
}

/** The endpoint of `method` `path`, a refusal for a media path with no such endpoint, or null for any other path. */
export function routeMediaApi(method: string, path: string): MediaApiRoute {
  if (!isMediaApiPath(path)) return null
  const p = trimmed(path)
  const image = IMAGE_PATHS[p]
  if (image) return answer(image, method)
  if (p === '/v1/videos') return answer(VIDEOS, method)
  const segments = p.startsWith('/v1/videos/') ? p.slice('/v1/videos/'.length).split('/') : []
  if (segments.length === 0 || segments.some((s) => s === '')) return { refusal: 'not_found' }
  if (segments.length === 1) return answer(VIDEO, method, segments[0])
  if (segments.length === 2 && segments[1] === 'content') return answer(VIDEO_CONTENT, method, segments[0])
  return { refusal: 'not_found' }
}
