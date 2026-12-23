// The port of the media-store-integrity browser checks' Vite dev server: fixed, because Playwright reads its baseURL
// before global setup runs. Chosen away from the web UI's own dev port (5173).
export const MSTI_WEB_PORT = 5291
