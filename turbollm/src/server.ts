import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, normalize } from 'node:path'
import { setGlobalDispatcher } from 'undici'
import { registerApi } from './api/routes'
import { registerLinkAdminRoutes } from './api/link-admin-routes'
import { registerRemoteApi } from './remote/routes'
import { registerChatRoutes } from './chat/chat-routes'
import { registerChatMediaRoutes } from './chat/media/chat-media-routes'
import { registerFolderFileRoutes } from './chat/folder-file-routes'
import { registerChatAgentRoutes } from './chat/chat-agent-routes'
import { registerPresetRoutes } from './api/preset-routes'
import { registerAgentRoutes } from './agents/agent-routes'
import type { Deps } from './deps'
import { type GatewayOptions, registerGateway } from './gateway/gateway'
import { featureForPath } from './telemetry/feature-map'
import { registerTerminalRoutes } from './terminal/terminal-routes'
import { registerRoutineRoutes } from './routines/routine-routes'
import { registerEventsRoutes } from './events/events-routes'
import { eventChannel } from './services/event-channel'
import { registerReloadRoutes } from './api/reload-routes'
import { registerMedia } from './media/http/register-media'
import { invalidateOnWrite } from './events/write-invalidation'
import { lanAuth, codeAuth, appSecretProof, isTunneled, localPort } from './auth'
import { registerLinkApi, registerLinkAuth } from './link/link-routes'
import { mountExtApi } from './ext/mount'
import { PublicRunManager } from './ext/run-manager'
import { createMakeBody } from './ext/generation'
import { DEFAULT_AUDIT_RETENTION_DAYS } from './ext/audit'
import { extErrorHandler } from './ext/errors'
import { daemonTick } from './util/daemon-ticks'
import { createDaemonDispatcher } from './util/daemon-dispatcher'

// Reuse TCP connections for all engine and HF fetch calls. Without this, Node
// opens a new connection per request — ~5–20 ms of extra latency every Claude
// Code turn (it sends back-to-back requests at each agentic step).
setGlobalDispatcher(createDaemonDispatcher())

const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'webdist')

// createApp builds the daemon's full HTTP surface (spec 02/03/06/08): health,
// the internal API, the engine gateway, and the embedded React SPA.
export function createApp(d: Deps, opts: { gateway?: GatewayOptions } = {}): Hono {
  const app = new Hono()

  // Backstop for the "unhandled throw reaches Hono's default handler, which returns a bare,
  // non-JSON text/plain 500" failure class on the external chat API (round 1's C3, round 3's
  // N5/N6-regression fix — each prior fix closed one specific trigger, not the underlying gap).
  // Hono only supports ONE `onError` handler per app instance (confirmed: `compose()` always
  // receives `this.errorHandler` — never undefined, since Hono itself defaults it to its own
  // generic-500 producer — so a per-route-group `try { await next() } catch {}` middleware can
  // NEVER observe a downstream throw; it always resolves normally once Hono's own dispatch layer
  // has already converted the error into a response, well before the rejection could reach a
  // middleware's own `next()` call). `extErrorHandler` (errors.ts) is scoped internally to only
  // reshape `/api/ext/v1/*` responses — see its own doc comment.
  app.onError(extErrorHandler)

  // /v1/* (OpenAI/Anthropic-compatible gateway) stays fully permissive — arbitrary
  // client software (Claude Code, other CLIs/tools) needs to reach it cross-origin,
  // and it carries no browser-fingerprinting surface the way /api/* does.
  app.use(
    '/v1/*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'x-api-key', 'X-TurboLLM-Auth'],
    }),
  )
  // /api/v1/sysinfo alone answers one other origin (ADR-216 open question, resolved): wildcard
  // CORS on /api/* let ANY website silently read a loopback user's GPU/CPU/RAM via
  // unauthenticated /api/v1/sysinfo while the daemon runs — a fingerprinting surface, not just
  // the turbollm.dev "Suggest for my hardware" integration it was added to support. Compat
  // swept 2026-07-22: that page (docs/site-build/pages/what-can-i-run.html) is the ONLY real
  // cross-origin /api/* caller, running from the production origin, and it reads sysinfo and
  // nothing else. The allowlist used to cover all of /api/*, so a script on turbollm.dev (a
  // compromised deploy, an XSS) could read every keyless loopback GET: conversations, settings
  // (stdio MCP env values included), the live Code terminal ids. Every other /api route
  // answers no cross-origin read, and a preflight to one gets no CORS headers, so it fails. A
  // same-origin request (the app's own served UI) is unaffected either way — the browser never
  // applies CORS to it.
  app.use(
    '/api/v1/sysinfo',
    cors({
      origin: 'https://turbollm.dev',
      allowMethods: ['GET', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'x-api-key', 'X-TurboLLM-Auth'],
    }),
  )
  app.use('*', async (c, next) => {
    c.header('Server', `TurboLLM/${d.version}`)
    await next()
  })

  // LAN auth gate (spec 06 §5): once LAN-exposed and requireApiKey is on (the default),
  // requires a valid API key for non-loopback /api/* and /v1/* calls. Not a no-op while
  // loopback-only either: it admits keyless only loopback callers whose Host names this machine
  // (and, on Android, that carry the app secret), and refuses browser cross-site writes to
  // /api/* — see lanAuth's doc comment.
  //
  // GET /api/v1/app-proof: TurboLLM-Android asks it before it sends its app secret anywhere (see
  // appSecretProof), so it is answered ahead of lanAuth: the app holds no credential it may send
  // yet, and the answer is only an HMAC of the caller's own nonce. Without the secret (desktop,
  // npm, Docker) the route does not exist: the request goes on exactly as before.
  app.get('/api/v1/app-proof', async (c, next) => {
    if (!process.env.TURBOLLM_APP_SECRET) return next()
    const proof = appSecretProof(c)
    if (!proof) {
      const message = 'nonce must be 32-128 lowercase hex characters.'
      return c.json({ error: { code: 'bad_request', message } }, 400)
    }
    return c.json({ proof })
  })
  app.use('*', lanAuth(d))
  // Code-specific gate (independent of requireApiKey — see auth.ts's codeAuth doc comment):
  // Code always needs a key from a non-host device, even when the rest of the app is open.
  app.use('/api/v1/code/*', codeAuth(d))

  // Turbo Link's own gate (ADR-376). MUST come after lanAuth so an ordinary LAN request is
  // still subject to the normal gate; it is an INVERSION of lanAuth and exempts nothing,
  // including loopback (spec §3.3). Registered here, above the telemetry middleware, so a
  // rejected peer never counts as feature usage — the façade's HANDLERS are registered
  // below it instead (see registerLinkApi).
  registerLinkAuth(app, d)

  // Feature-discovery + feature-engagement telemetry (ADR-299, the latter's
  // wiring added by the telemetry-review follow-up). Runs AFTER the auth gates
  // above, so a request that was rejected never counts as the user discovering
  // or using anything. Only the path is inspected — never the body, never the
  // query string — and the emitter itself decides whether consent permits
  // recording it. `firstUse` answers "did they ever discover this feature";
  // `useFeature` answers "are they still using it" — deliberately both, since
  // discovery data alone can't tell a one-time click from real engagement.
  app.use('*', async (c, next) => {
    const feature = d.telemetry ? featureForPath(c.req.path) : null
    if (feature !== null) {
      d.telemetry?.firstUse(feature)
      d.telemetry?.useFeature(feature)
    }
    await next()
  })

  // Announces successful writes to config-backed state (settings, engines, models) on the invalidation
  // bus that GET /api/v1/events streams (review 4.14). After the auth gates, so a refused write is not
  // announced; ahead of every route, since a route that answers without next() skips later middleware.
  app.use('/api/v1/*', invalidateOnWrite())

  // Turbo Link façade HANDLERS (ADR-376) — gate already registered above.
  //
  // These must come after the feature-telemetry middleware directly above. Hono composes
  // matching handlers in registration order, so a route handler that returns without
  // calling next() short-circuits every middleware registered later: registered above the
  // telemetry middleware, `POST /api/link/v1/hello` never reached it, and the `link`
  // feature was recorded for exactly one case — a 404 on a path the façade does not serve.
  // A metric that fires only on failures is worse than none. Every future façade route
  // inherits this ordering, so keep the registration here.
  registerLinkApi(app, d, { authAlreadyRegistered: true })

  // `pid`: `turbollm --stop` and the one-daemon start guard (daemon-pid.ts confirmTurbollm) take
  // only the pidfile's own pid answering as the daemon. Any TurboLLM on a stale pidfile's port
  // used to pass, and --stop then killed whatever unrelated process had since got that pid. That
  // probe is local, and /healthz needs no key, so a request through remote access is not told:
  // it gets `pid: null`, which that probe refuses. Not the key left out, which the probe reads as
  // an older TurboLLM and accepts: the remote-access ingress serves this app on a loopback port
  // (6997, or 6996 beside a daemon on 6997), so a stale pidfile naming that port, left by another
  // daemon, passed there. Left out only where isTunneled cannot tell (remote access on, the local
  // port unreadable): a local probe is then taken as from an older TurboLLM, as before.
  app.get('/healthz', (c) => {
    const pid = !isTunneled(c, d) ? process.pid : localPort(c) === undefined ? undefined : null
    return c.json({ status: 'ok', version: d.version, ...(pid === undefined ? {} : { pid }) })
  })

  registerApi(app, d)
  registerRemoteApi(app, d)
  registerLinkAdminRoutes(app, d)
  registerChatRoutes(app, d)
  registerChatMediaRoutes(app, d)
  registerFolderFileRoutes(app, d)
  registerChatAgentRoutes(app, d)
  registerPresetRoutes(app, d)
  registerAgentRoutes(app, d)
  // Code/Agents routes are registered lazily — see registerCodeRoutesIfSupported below —
  // not here, so createApp() itself never touches that dependency chain.
  registerTerminalRoutes(app, d)
  registerRoutineRoutes(app, d)
  registerGateway(app, d, opts.gateway)
  registerEventsRoutes(app, eventChannel(d))
  registerReloadRoutes(app, d)
  if (d.media) registerMedia(app, d, d.media)

  // External chat API (spec 27) — flag-gated off by default (config.ts's `api.ext.enabled`);
  // mountExtApi registers nothing at all when the flag is off, so this is a true no-op for
  // every existing install until an operator opts in. Runs do not RESUME across a restart
  // (spec 27 §6.4) — an in-flight generation is gone with the process either way — but the
  // RECORD must survive, so a client that reconnects after a daemon bounce gets an honest
  // `failed`/`daemon_restarted` answer instead of a 404 that looks like the run never
  // existed. `db: d.db` is what makes `extRuns.reconcileOnStartup()` below operate on the
  // real, persisted `ext_runs` table rather than an always-empty in-memory map (Phase 4
  // Task 1's whole reason for existing). The reaper/prune tick mirrors the pattern already
  // used elsewhere in this codebase for background sweeps (cli.ts's
  // routineScheduler/cliInteractiveSweepTimer): unref'd so a pending tick can never keep the
  // process alive on its own.
  const extRuns = new PublicRunManager({ orphanTimeoutMs: 5 * 60_000, db: d.db })
  extRuns.reconcileOnStartup()
  const ext = mountExtApi(app, d, extRuns, { makeBody: createMakeBody(d) })
  // Release-gate I10: a public run's tools currently run under the LOCAL install's own
  // toolPolicies/autoAllowAll (generation.ts), not an independent trust boundary — a remote
  // tenant's chat can execute run_code/fetch_url (and any configured MCP tool) on installs
  // where those are allow-policy. Shipped as an explicit, logged, EXPERIMENTAL opt-in (not
  // blocked on building a separate ext-specific tool allowlist) rather than silently — an
  // operator enabling this should see the trust-model change called out at the exact moment
  // they turn it on, every time the daemon starts with it enabled.
  if (ext) {
    console.warn(
      '[ext-api] /api/ext/v1 is enabled (EXPERIMENTAL). Remote tenants currently inherit this ' +
      "install's own tool permissions for public generations, including run_code if it's " +
      'allow-policy here — see config.json\'s api.ext doc comment.',
    )
  }
  // A daemonTick (unref'd), which the restart keeper stops: its audit prune ran on the chat store the keeper had
  // closed, threw from its timer, and ended the keeper and TurboLLM with it (util/daemon-ticks.ts).
  daemonTick(() => {
    extRuns.reapOrphans()
    extRuns.prune(60 * 60_000)
    // Idempotency entries outlive individual runs on purpose (24h default TTL vs the 1h run
    // prune above) — see routes.runs.ts's `idempotency_replay_expired` handling for how a
    // replay of an already-pruned run fails closed instead of double-generating. Still needs
    // its own bound, so expired entries don't accumulate forever.
    ext?.idempotency.prune()
    // The audit trail (spec 27 §10) outlives both of the above by design — "who did what" is
    // exactly the record an operator wants to still have after a run has aged out of the
    // reaper above — but it still needs its own bound so ext_audit doesn't grow forever.
    ext?.audit.prune(DEFAULT_AUDIT_RETENTION_DAYS)
  }, 30_000)

  return app
}

/** Embedded SPA with client-side-routing fallback (spec 08 §1) — a catch-all `GET /*`, so it
 *  MUST be the last route registered on `app`. Kept out of `createApp()` and called separately,
 *  after `registerCodeRoutesIfSupported()`, because Hono routes are matched in REGISTRATION
 *  order for an overlapping catch-all: a specific route added after `/*` is already registered
 *  never gets reached, it falls through to this handler's 404 first (confirmed live — this is
 *  what silently 404'd every `/api/v1/code/*` route from a7a85c2 onward, since that commit moved
 *  Code/Agents route registration to run lazily, after `createApp()` returned with `/*` already
 *  in place; the old inline comment claiming registration order didn't matter was wrong). */
export function registerSpaFallback(app: Hono, webRoot: string = WEB_ROOT): void {
  app.get('/*', (c) => {
    const path = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, '')
    if (path.startsWith('api/') || path.startsWith('v1/')) {
      return c.json({ error: { code: 'not_found', message: 'Unknown endpoint.' } }, 404)
    }
    let file = normalize(join(webRoot, path || 'index.html'))
    if (!file.startsWith(webRoot) || !existsSync(file) || statSync(file).isDirectory()) {
      file = join(webRoot, 'index.html')
    }
    if (!existsSync(file)) return c.text('web ui not built — run `npm run build:web`', 500)
    const headers: Record<string, string> = { 'Content-Type': contentType(file) }
    if (headers['Content-Type'].startsWith('text/html')) {
      // No site may frame the UI (see NO_FRAMING_CSP). One CSP header: on Android the frame rule
      // rides in APP_SECRET_CSP, so the page is never under two policies.
      headers['X-Frame-Options'] = 'DENY'
      headers['Content-Security-Policy'] = process.env.TURBOLLM_APP_SECRET ? APP_SECRET_CSP : NO_FRAMING_CSP
    }
    return new Response(readFileSync(file), { status: 200, headers })
  })
}

/** Sent, with `X-Frame-Options: DENY` for browsers that predate frame-ancestors, on every HTML
 *  response of the UI. The browser defences on /api (Fetch Metadata and Origin checks on writes,
 *  the Host check) key on where a request comes from, and a page that FRAMES the UI makes its
 *  requests from the UI's own origin: same-origin, an Origin matching the Host, and on the
 *  default loopback bind full keyless host trust. So any site could load
 *  http://127.0.0.1:6996/settings in a transparent iframe and turn a few lured clicks into real
 *  ones (LAN on, "Require an API key" off, a key minted, a model deleted). Nothing legitimate
 *  frames the UI: the desktop app and the Android WebView load it top-level, and the artifact
 *  iframes are srcdoc documents, which have no response of their own for either header to
 *  apply to (Chromium was checked to still run and read them under this policy). */
const NO_FRAMING_CSP = "frame-ancestors 'none'"

/** Sent on the UI's HTML in place of NO_FRAMING_CSP, whose frame rule it ends with, when
 *  `TURBOLLM_APP_SECRET` is set (TurboLLM-Android, see auth.ts). The app's WebView blocks
 *  requests to other 127.0.0.1 ports, but `shouldInterceptRequest` never
 *  sees redirect hops: an https image in a model card or chat reply could 302 to
 *  `http://127.0.0.1:<another app's port>` and carry the host-only `turbollm_app` cookie there.
 *  CSP is re-checked on every hop and `'self'` is port-exact, so its first two directives close that.
 *  Plain-http images (model cards, markdown in replies) still load: a port-less `http://*` matches
 *  only the scheme's default port, 80, which an Android app cannot bind without root — and Chromium
 *  was checked to still refuse a 302 hop to `http://127.0.0.1:<port>` under this policy.
 *  The WebView routes no WebSocket through that block either, and Chromium sends the cookie on a
 *  WebSocket to `ws://127.0.0.1:<an engine's port>` and on a sendBeacon to another port: connect-src
 *  takes 'self' (the UI's fetches, its SSE tails and its terminal WebSocket on the same port), data:
 *  (the page's own fetch of an artifact export's data: URL), and blob:, https: and wss:, which
 *  nothing needs today; but no plain http or ws. https: and wss: reach a loopback port only over
 *  TLS, which the WebView cannot complete with one: no trusted certificate names 127.0.0.1, and the
 *  app overrides neither onReceivedSslError nor the network security config (either would make
 *  them a way to another app's TLS port, such as Syncthing's 127.0.0.1:8384, with the cookie).
 *  An artifact connects nowhere either way: its srcdoc carries a meta policy of its own,
 *  `default-src 'none'` (web ArtifactCard buildSrcdoc), and both apply.
 *  Nothing else is restricted: artifact srcdoc iframes inherit this policy and need inline
 *  scripts (frame-ancestors is never applied to them). */
const APP_SECRET_CSP = `img-src 'self' http://* https: data: blob:; media-src 'self' http://* https: data: blob:; connect-src 'self' https: wss: data: blob:; ${NO_FRAMING_CSP}`

/** Registers the Code/Agents feature's routes, lazily — call once, right after
 *  `createApp()`, before the server starts accepting connections. NOT folded into
 *  `createApp()` itself: `code-routes.ts` imports `code-session.ts`, which statically
 *  imports `@earendil-works/pi-ai`/`pi-coding-agent`, which pull in `pi-tui` and `marked`.
 *  Those use `\p{...}` Unicode-property regex syntax pervasively (emphasis/strikethrough
 *  tokenizing, terminal text width) — TurboLLM Android's embedded `nodejs-mobile` runtime
 *  ships a Node build without full ICU data, and can't even PARSE that syntax (a
 *  module-load-time SyntaxError, not a catchable runtime one — confirmed live, it crashed
 *  the whole daemon before any of its own code ran, see TurboLLM Android's BLUEPRINT.md
 *  Spike D). A dynamic import here means that whole dependency chain is never even
 *  resolved on a platform that can't run it, since Code/Agents needs `node-pty` (also
 *  unavailable there) regardless — skipping registration entirely on Android costs nothing
 *  real. Every other platform's behavior/route surface is unchanged (import resolves
 *  immediately, same handlers as before, still registered in the same relative order
 *  before terminal/routine/gateway/ext) — PROVIDED the caller registers the SPA catch-all
 *  (`registerSpaFallback`, below) only AFTER awaiting this, never before: Hono matches routes
 *  in registration order for an overlapping catch-all, so a `/*` added first silently shadows
 *  every Code/Agents route added afterward (this is exactly what a7a85c2 broke — see
 *  `registerSpaFallback`'s doc comment). */
export async function registerCodeRoutesIfSupported(app: Hono, d: Deps): Promise<void> {
  if (process.platform === 'android') return
  // code-routes.ts ships as its OWN tsup entry (see tsup.config.ts), loaded through a
  // specifier esbuild cannot follow, so this dynamic import can never pull the pi-coding-agent
  // chain into cli.js's own static output (a static import did exactly that once, confirmed
  // live). Same build pass as cli.js, so the modules both reach are one instance. The specifier is built
  // via pathToFileURL(join(...)) rather than `new URL('./relative', import.meta.url)` on
  // purpose — that two-argument form is a recognized esbuild asset-reference idiom (the
  // same one builtin.ts's WORKER_PATH deliberately relies on for `new Worker(url)`) and
  // esbuild resolves/inlines it at BUILD time even inside `import()`, defeating the whole
  // point of a lazy import — also confirmed live, the actual bug this works around.
  const hereFile = fileURLToPath(import.meta.url)
  const isDev = hereFile.endsWith('.ts')
  const modPath = join(dirname(hereFile), isDev ? 'code' : '.', `code-routes${isDev ? '.ts' : '.js'}`)
  const { registerCodeRoutes } = await import(pathToFileURL(modPath).href)
  registerCodeRoutes(app, d, d.codeRuns)
}

function contentType(file: string): string {
  const ext = file.slice(file.lastIndexOf('.')).toLowerCase()
  const map: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.map': 'application/json',
    '.wasm': 'application/wasm',
    '.onnx': 'application/octet-stream',
  }
  return map[ext] ?? 'application/octet-stream'
}
