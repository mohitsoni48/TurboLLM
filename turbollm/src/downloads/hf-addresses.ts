// Hugging Face addresses as the download manager reads and builds them: the origin the token may go to, resolve
// addresses at a branch or a commit, and the blob viewer address a user may paste.
import { SINGLE_FILE_MODEL_RE } from './download-types'

/** Where real HF resolve URLs are built and parsed against. Overridable only via `TURBOLLM_HF_BASE`, set exclusively by
 *  docker-compose.test.yaml's E2E harness so its fixture HF server is what the download code reaches. */
export function hfBaseUrl(): string {
  const override = process.env.TURBOLLM_HF_BASE?.trim()
  return override ? override.replace(/\/+$/, '') : 'https://huggingface.co'
}

/** True when `u` is on the HF origin (scheme, host and port of {@link hfBaseUrl}): the only place the token may go. */
export function isHfOrigin(u: string): boolean {
  try {
    return new URL(u).origin === new URL(hfBaseUrl()).origin
  } catch {
    return false // not a URL at all: certainly not the HF origin
  }
}

/** True when `u` is a Hugging Face resolve URL at a commit (`<owner>/<repo>/resolve/<40 hex>/…`): its bytes never
 *  change. */
export function isHfCommitUrl(u: string): boolean {
  if (!isHfOrigin(u)) return false
  const parts = new URL(u).pathname.split('/').filter(Boolean)
  const ri = parts.indexOf('resolve')
  return ri >= 2 && /^[0-9a-f]{40}$/.test(parts[ri + 1] ?? '')
}

/** True when `a` and `b` are Hugging Face resolve URLs of one file of one repo, at any revisions. */
export function sameHfFile(a: string, b: string): boolean {
  const fa = hfFileOf(a)
  return fa !== undefined && fa === hfFileOf(b)
}

function hfFileOf(u: string): string | undefined {
  if (!isHfOrigin(u)) return undefined
  const parts = new URL(u).pathname.split('/').filter(Boolean)
  const ri = parts.indexOf('resolve')
  if (ri < 2 || parts.length < ri + 3) return undefined
  // A space cannot occur in a URL's path, so it keeps the repo apart from the file path.
  return `${parts.slice(0, ri).join('/')} ${parts.slice(ri + 2).join('/')}`
}

/** The repo, revision and repo-relative file path of an HF resolve URL of a single-file model
 *  (`<hfBaseUrl()>/<owner>/<repo>/resolve/<rev>/<path…>`), segments URL-decoded; null for anything else, which stays a
 *  raw import. */
export function parseHfResolveUrl(u: string): { repo: string; rev: string; rfilename: string } | null {
  let parsed: URL
  let base: URL
  try {
    parsed = new URL(u)
    base = new URL(hfBaseUrl())
  } catch {
    return null // not a URL: a raw import's own check refuses it
  }
  // hf.co is Hugging Face's short domain: it only redirects to huggingface.co, a cross-origin hop the token is dropped
  // on, so it is read as the link it stands for.
  const shortHf = parsed.hostname === 'hf.co' && base.hostname === 'huggingface.co'
  if (parsed.hostname !== base.hostname && !shortHf) return null
  const parts = parsed.pathname.split('/').filter(Boolean)
  const ri = parts.indexOf('resolve')
  if (ri < 2 || parts.length < ri + 3) return null
  const repo = parts.slice(0, ri).join('/')
  const rev = decodeURIComponent(parts[ri + 1])
  const rfilename = parts
    .slice(ri + 2)
    .map((s) => decodeURIComponent(s))
    .join('/')
  if (!repo.includes('/') || !rev || !rfilename || !SINGLE_FILE_MODEL_RE.test(rfilename)) return null
  return { repo, rev, rfilename }
}

/** An HF resolve URL for a repo-relative file, each path segment encoded and the `/` separators kept. */
export function hfResolveUrl(repo: string, rev: string, rfilename: string): string {
  const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/')
  return `${hfBaseUrl()}/${enc(repo)}/resolve/${encodeURIComponent(rev)}/${enc(rfilename)}`
}

/** An HF blob viewer URL rewritten to the resolve URL, so the request gets the file rather than the viewer page. */
export function normalizeHfBlobUrl(u: string): string {
  try {
    const parsed = new URL(u)
    if (parsed.hostname === 'huggingface.co') parsed.pathname = parsed.pathname.replace(/\/blob\//, '/resolve/')
    return parsed.toString()
  } catch {
    return u // not a URL: the scheme check that follows refuses it
  }
}

/** The URL's pathname, or '' for a malformed URL. */
export function safePathname(u: string): string {
  try {
    return new URL(u).pathname
  } catch {
    return '' // a malformed URL names no file
  }
}
