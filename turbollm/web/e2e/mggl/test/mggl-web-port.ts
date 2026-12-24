// The port of the gallery layout checks' Vite dev server: fixed, because Playwright reads its baseURL before global
// setup runs. Away from the web UI's own dev port (5173) and the msti checks' (5291).
export const MGGL_WEB_PORT = 5292
