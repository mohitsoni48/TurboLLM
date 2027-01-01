// Which markdown image sources a chat reply may load (MGCH-C-095, MGCH-C-112): only an absolute http or https URL. Any
// other source (a media reference the model made up, a relative path, a data URI, a protocol-relative or file URL) is
// shown as its alt text, so no request is ever made for it.

const LOADABLE_PROTOCOLS = new Set(['http:', 'https:'])

export function isLoadableImageSource(src: string): boolean {
  if (!URL.canParse(src)) return false
  const url = new URL(src)
  return LOADABLE_PROTOCOLS.has(url.protocol) && url.host !== ''
}
