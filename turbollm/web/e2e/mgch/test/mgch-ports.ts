// The fixed ports of the media-generation/chat browser checks, read by the Playwright config before global setup runs:
// the Vite dev server the page loads from, and the local https fixture server that `example.com` is mapped to by
// Chrome's host resolver rules (flow:mgch-markdown-image-sources). Chosen away from 5173 (web dev) and 5291 (msti).
export const MGCH_WEB_PORT = 5295
export const MGCH_HTTPS_FIXTURE_PORT = 5296
/** The one host name the browser may resolve besides loopback; every other lookup fails, so no real host is reached. */
export const MGCH_MAPPED_HOST = 'example.com'
