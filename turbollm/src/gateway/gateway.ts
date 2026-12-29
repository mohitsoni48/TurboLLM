// Gateway: /v1/* OpenAI-compatible pass-through + Anthropic translation (spec 06).
import { randomUUID } from 'node:crypto'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { streamSSE } from 'hono/streaming'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { createPatch } from 'diff'
import type { Deps } from '../deps'
import type { GenerationGate } from '../agents/gate'
import type { Manager } from '../engines/manager'
import type { RetryReason } from './model-router'
import type { ToolCallRecord } from '../chat/db'
import { clampMaxTokens } from '../config/config'
import { GATEWAY_MAX_BODY_MB } from '../config/config-bounds'
import {
  applyEngineTokenLimit, EMBEDDINGS_UNAVAILABLE, engineModelAlias, engineWithholdsEmbeddings, engineWithholdsTools,
  engineWithholdsVision, shapeForEngine, VISION_UNAVAILABLE,
} from '../engines/compat'
import { litertLmForcedToolChoiceError, litertLmUnappliedParameters, shapeLitertLmRequest } from '../engines/litert-lm-request'
import { unlistedForLoading } from '../engines/registry'
import { isKeylessCrossSite, presentedKey } from '../auth'
import { noteLocalActivity } from '../link/host-idle'
import { linkHeaders, proxyStream } from '../link/link-proxy'
import { formatRemoteId } from '../link/model-id'
import type { ModelEntry } from '../models/scanner'
import { isTextClassifier, textClassifierKind } from '../models/text-classifier'
import { extractParams, summarizeRequest, drainOpenAiSseForLog, requestLogConfig, type RequestLogFinal } from '../observability/request-log'
import { sessionAuth } from '../code/session-auth'
import type { RemoteTarget } from '../link/link-proxy'
import { reasoningLevelsOf, type ReasoningLevels } from '../models/reasoning-levels'
import { fitReasoningEffort, parseReasoningEffort, reasoningLevelsFor } from '../chat/reasoning-effort'
import { classifyHarness } from '../telemetry/classify'
import { anthropicContentError, anthropicShapeError, mapToOpenAI, mapFromOpenAI, streamToAnthropic, messageStartEvent, pingWhilePending, DEFAULT_PING_INTERVAL_MS, type AnthropicRequest, type StreamToolCall } from './anthropic'
import { analyzeTurn, applyAgentGuidance } from './agent-guidance'
import { audioEndpointFor, handleAudioRequest } from './audio-endpoints'
import { classifyGateError, openAiChatGateError } from './gate-errors'
import { asksForAudioOutput, audioRefusalResponse, handleAudioChatCompletion, readAudioChatRequest } from './audio-chat'
import { handleJevRequest, jevEndpointFor } from './jev-endpoints'
import { isJsonObject, NOT_A_JSON_OBJECT } from './jev-serving'
import { routeMediaApi } from '../media/api/domain/api-route'
import { handleMediaApi } from '../media/api/http/media-api-handler'
import { heldAnswer, messagesHeldRequest, v1HeldRequest } from './held-requests'
import { appendNudges, appendSystemRules, declaresTools, openAiRequestView } from './openai-guidance'
import {
  extractSearchQuery,
  findServerTool,
  isNestedSearchRequest,
  runWebSearchServerTool,
  serverToolMessage,
  serverToolSseEvents,
} from './server-tools'
import { servingEngineKind } from '../engines/serving'
import { engineRequestHeaders } from '../engines/engine-headers'
import { redactLocalPaths } from '../util/redact-paths'

/** Resolve the Code session (if any) a gateway request belongs to, from the same token a
 *  terminal-launched CLI carries as its ANTHROPIC_AUTH_TOKEN / OpenAI-compatible apiKey
 *  (session-auth.ts, terminal-routes.ts). `codeSessionId` is null for the shared static token,
 *  a manually-run `turbollm launch`, or any other client — those get no per-session
 *  overrides/attribution. Returns `token` too so callers needn't re-parse headers to also look
 *  up the thinking-budget override. */
function resolveCodeSession(c: Context): { token: string; codeSessionId: string | null } {
  const token = presentedKey(c)
  return { token, codeSessionId: token ? sessionAuth.resolve(token) : null }
}

/** Classify this request's client from its `User-Agent` header (spec 23 §3.5, Phase 5:
 *  the gateway read zero request headers before this) and report `harness_first_seen`
 *  as a side effect — one read per request, shared by both gateway entry points, so
 *  every code path that resolves a harness also contributes to that once-per-value
 *  ledger. `d.telemetry` is optional (tests / a middleware stub), and this must never
 *  affect the actual request, hence the swallow. */
function resolveHarness(c: Context, d: Deps, protocol: 'anthropic' | 'openai'): string {
  const harness = classifyHarness(c.req.header('user-agent'))
  try { d.telemetry?.harnessFirstSeen(harness, protocol) } catch { /* best-effort */ }
  return harness
}

/** An AbortController that fires when the CLIENT disconnects (Claude Code cancels a
 *  turn, hits ESC, times out, or closes). Wiring its signal into the upstream engine
 *  fetch is what stops abandoned requests from running to completion and clogging the
 *  engine's queue — the in-app chat path already does this; the gateway must too. */
export function clientAbort(c: { req: { raw: Request } }): AbortController {
  const ac = new AbortController()
  const sig = c.req.raw.signal
  if (sig) {
    if (sig.aborted) ac.abort()
    else sig.addEventListener('abort', () => ac.abort(), { once: true })
  }
  return ac
}

/** Best-effort extraction of a structured error from a failed engine (llama.cpp-family) HTTP
 *  response, passed through `redact` (the gateway hands its clients redactLocalPaths) before it leaves. These engines mirror the OpenAI `{error:{message,type}}` shape on failure; falls
 *  back to the raw body (truncated) when it isn't JSON-shaped, so a crash page or a plain-text
 *  panic still surfaces something readable instead of a blanket "Engine error." */
export async function describeEngineError(
  res: Response,
  redact: (text: string) => string = (t) => t,
): Promise<{ message: string; type?: string }> {
  const raw = await res.text().catch(() => '')
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; type?: string } }
    if (parsed.error?.message) return { message: redact(parsed.error.message), type: parsed.error.type }
  } catch { /* not JSON — fall through to raw */ }
  return { message: redact(raw.slice(0, 2000)) || `Engine returned HTTP ${res.status}.` }
}

/** Map an engine's real HTTP status to the closest Anthropic error `type` (spec 06) when the
 *  engine's own body didn't already carry one — lets Claude Code's own error handling react to
 *  the actual failure class (bad request vs. overloaded vs. generic) instead of every distinct
 *  cause surfacing identically as a hardcoded 'api_error'. */
function anthropicErrorType(status: number): string {
  if (status === 400) return 'invalid_request_error'
  if (status === 404) return 'not_found_error'
  if (status === 429) return 'rate_limit_error'
  if (status === 503) return 'overloaded_error'
  return 'api_error'
}

/** Hono's `c.json(body, status)` only accepts its own narrow `ContentfulStatusCode` union, not
 *  a plain `number` — clamp an upstream engine's real status into a valid HTTP error range
 *  first (it's always >= 400 here, called only from a `!res.ok` branch) so a malformed or
 *  out-of-range status from a misbehaving engine can't crash response construction. */
function asClientStatus(status: number): ContentfulStatusCode {
  return (status >= 400 && status <= 599 ? status : 500) as ContentfulStatusCode
}

/** An embeddings request bound for an engine that {@link engineWithholdsEmbeddings}. Permanent: retrying won't help. */
const EMBEDDINGS_REFUSAL = { message: EMBEDDINGS_UNAVAILABLE, permanent: true }

/** True when an embeddings request would reach an engine with no embeddings through a load: the active engine, which a
 *  load starts on, withholds them, and the request names no model already running in a pool slot (which keeps its own
 *  engine). Asked before route(), so the request loads and evicts nothing. A linked machine's id is left to route(). */
function embeddingsWithheldBeforeRouting(d: Deps, requestedModel: string): boolean {
  if (!engineWithholdsEmbeddings(d.registry.active()?.kind ?? '')) return false
  if (d.modelRouter.resolveRemoteTarget(requestedModel)) return false
  return !runsInPoolSlot(d, requestedModel)
}

function runsInPoolSlot(d: Deps, requestedModel: string): boolean {
  const entry = requestedModel.trim() ? d.modelRouter.resolveLocal(requestedModel) : undefined
  return entry !== undefined && d.modelRouter.aliveSlots().some((s) => !s.primary && s.modelKey === entry.key)
}

/** The OpenAI-shaped 503 for a request the router could not place; a permanent refusal also tells the client not to
 *  retry (see the identical line in /v1/messages). */
function modelNotLoaded(c: Context, refusal: { message: string; permanent?: boolean; reason?: RetryReason }): Response {
  if (refusal.permanent) c.header('x-should-retry', 'false')
  setRetryAfter(c, refusal)
  return c.json({ error: { message: refusal.message, type: 'model_not_loaded', code: 'model_not_loaded' } }, 503)
}

interface WrongEndpointRefusal {
  code: 'jev_model_wrong_endpoint' | 'laya_model_wrong_endpoint'
  message: string
}

/** Why a chat / embeddings / messages request naming a text classification model is refused, and where to go
 *  instead. One rule for Jev and Laya (ADR-444); each runtime keeps its own error code and endpoint pointer. */
function wrongEndpointRefusal(entry: ModelEntry, request: 'chat' | 'embeddings'): WrongEndpointRefusal {
  return textClassifierKind(entry) === 'jev'
    ? { code: 'jev_model_wrong_endpoint', message: jevWrongEndpointMessage(entry.name, request) }
    : { code: 'laya_model_wrong_endpoint', message: layaWrongEndpointMessage(entry.name, request) }
}

function jevWrongEndpointMessage(modelName: string, request: 'chat' | 'embeddings'): string {
  const cannot = request === 'chat' ? 'chat' : 'produce embeddings'
  return `'${modelName}' is a text classification model (Jev): it labels premise/hypothesis pairs and cannot ${cannot}. ` +
    'Call POST /v1/systemone (or /v1/classify, /v1/rerank) instead.'
}

function layaWrongEndpointMessage(modelName: string, request: 'chat' | 'embeddings'): string {
  const cannot = request === 'chat' ? 'chat' : 'produce embeddings'
  return `'${modelName}' is a text classification model (Laya): it answers System One questions and cannot ${cannot}. ` +
    'Call POST /v1/systemone instead.'
}

/** How GET /v1/models marks a text classification model: its own kind, and the task it serves instead of chat. */
function textClassifierListing(m: ModelEntry): Record<string, string> {
  const kind = textClassifierKind(m)
  return kind ? { kind, task: 'text-classification' } : {}
}

/** The engine a LOCAL route landed on, which owns the request's bookkeeping (scalability review 1.1, 1.5): a keep-N
 *  pool slot's own Manager (RouteResult's `manager`), else the primary. Its generation count, stats and live
 *  progress go on it — counted on the primary, a generating pool slot read as idle to its idle-TTL watchdog and to
 *  keep-N eviction, either of which could stop it mid-stream, while the primary was kept alive by work it was not
 *  doing. Its gate is its own, sized by its own `--parallel` (Deps.gateFor): one gate sized from the primary queued a
 *  pool model behind the primary's traffic, and with an unbounded vLLM/MLX primary left a `--parallel 1` pool slot
 *  ungated (ADR-315's cap, on the engine it never looked at). `d.gate` where no per-engine gates are wired. A remote
 *  route touches neither: its callers skip both under `localAccounting` / `!remote`. */
function servingEngine(d: Deps, route: { manager?: Manager }): { manager: Manager; gate: GenerationGate | undefined } {
  const manager = route.manager ?? d.manager
  return { manager, gate: d.gateFor?.(manager) ?? d.gate }
}

/** Seconds a client waits before retrying a refusal that clears once a reply finishes or a tune ends. */
const BUSY_RETRY_AFTER_S = 5

/** `Retry-After` on a route refusal that clears by itself once the engines are free (RouteResult's `reason`), as the
 *  extension API sets it on its own 429s (ext/errors.ts): the SDKs' default backoff spends its retries in about a
 *  second, long before a reply ends (review L2). Not on ComfyUI's, whose render can run for minutes. */
function setRetryAfter(c: Context, refusal: { reason?: RetryReason }): void {
  if (refusal.reason) c.header('Retry-After', String(BUSY_RETRY_AFTER_S))
}

/** Same reasoning as classifyGateError, for a failed `fetch()` to the engine. */
function classifyFetchError(e: unknown, ac: AbortController): { status: ContentfulStatusCode; type: string; message: string } {
  const err = e as Error & { cause?: unknown }
  const isAbort = err.name === 'AbortError' || ac.signal.aborted
  const cause = err.cause instanceof Error ? `: ${err.cause.message}` : ''
  return {
    status: 500,
    type: 'api_error',
    message: isAbort
      ? 'Client disconnected before the engine responded.'
      : `${err.message || 'Engine unreachable.'}${cause}`,
  }
}

/** Test-only overrides for values otherwise hardcoded below (ADR-347 review follow-up) — the
 *  600s gate-acquire timeout and the 10s ping cadence can't otherwise be exercised by a fast
 *  unit test without either sleeping for real or never observing a ping/timeout at all. Omit in
 *  production; `registerGateway(app, d)` behaves exactly as before. */
export interface GatewayOptions {
  pingIntervalMs?: number
  gateAcquireTimeoutMs?: number
  /** Overrides CLIENT_IDLE_MS, the window a streaming client may go without reading. */
  clientIdleMs?: number
}

/** How long a streaming OpenAI client may go without pulling its next chunk before the gateway gives up on it
 *  (`tapForClient`). Reading is what keeps the engine generating, so a client that stops reading but keeps the
 *  connection open (paused reader, throttled tab, wedged tunnel with no RST) would otherwise hold the engine slot, the
 *  gate and the keep-N eviction block until generation ends. Two minutes outlasts any real reader's pause between
 *  chunks; the engine's own generation stalls (a long prefill) do not count, only the gap on the client's side. */
const CLIENT_IDLE_MS = 120_000

/** `gateway.maxBodyMb`, read on every /v1 request, so through the non-cloning read() (scalability 1.6). The default is
 *  generous because base64 vision payloads are large (config-bounds.ts GATEWAY_MAX_BODY_MB). */
const gatewayMaxBodyMb = (d: Deps): number => d.store.read().gateway?.maxBodyMb ?? GATEWAY_MAX_BODY_MB.default

/** The request-body cap for the gateway's routes (scalability review 4.4): `/v1/*` here, and the Turbo Link chat
 *  endpoint, which hands its body to the same handler (link/link-routes.ts).
 *  Each handler buffers its body whole and JSON.parses it synchronously, so over LAN/remote access one huge (or several
 *  concurrent) body is an OOM or a stalled event loop. bodyLimit refuses on Content-Length and, for a chunked body that
 *  announces none, counts bytes as they stream in and aborts at the cap — before any handler reads it. The cap is read
 *  per request so a config edit applies without a restart, and the refusal speaks the protocol of the route it hit
 *  (Anthropic's envelope on /v1/messages*, OpenAI's elsewhere). */
export function gatewayBodyLimit(d: Deps): MiddlewareHandler {
  return (c, next) => {
    const mb = gatewayMaxBodyMb(d)
    return bodyLimit({
      maxSize: mb * 1024 * 1024,
      onError: (ctx) => {
        const message = `Request body exceeds the gateway's ${mb} MB limit (gateway.maxBodyMb).`
        return ctx.req.path.startsWith('/v1/messages')
          ? ctx.json({ type: 'error', error: { type: 'request_too_large', message } }, 413)
          : ctx.json({ error: { message, type: 'invalid_request_error', code: 'request_too_large' } }, 413)
      },
    })(c, next)
  }
}

/** The reasoning levels of the model a gateway request reaches: a linked host's advertised ones for a remote
 *  route, else the entry the router would hit. */
function reasoningLevelsOfTarget(d: Deps, route: { remote?: RemoteTarget }, entry: ModelEntry | undefined): ReasoningLevels | undefined {
  if (route.remote) return reasoningLevelsFor(d, { remote: route.remote })
  return entry ? reasoningLevelsOf(entry) : undefined
}

export function registerGateway(app: Hono, d: Deps, opts: GatewayOptions = {}): void {
  const pingIntervalMs = opts.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS
  const gateAcquireTimeoutMs = opts.gateAcquireTimeoutMs ?? 600_000
  app.use('/v1/*', gatewayBodyLimit(d))

  // ── POST /v1/messages — Anthropic translation (spec 06 §2) ───────────────

  // `afterHold`: the request was held while media generation had the GPU and runs now (held-requests.ts).
  const handleMessages = async (c: Context, afterHold = false): Promise<Response> => {
    // The owner's own terminal agent. Turbo Link's façade never reaches this route, so
    // everything arriving here is by definition local (host-idle.ts).
    noteLocalActivity()
    const heldRequest = afterHold ? null : await messagesHeldRequest(c, d, pingIntervalMs, (ctx) => handleMessages(ctx, true))
    const held = heldRequest && (await heldAnswer(c, d, heldRequest))
    if (held) return held
    // Parse body first — needed to extract model for auto-swap (v0.6.0) and
    // to validate max_tokens before potentially waiting for a model swap.
    let req: AnthropicRequest
    try {
      req = (await c.req.json()) as AnthropicRequest
    } catch {
      return c.json(
        { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON body.' } },
        400,
      )
    }
    // JSON that is not an object (null threw at the first field read: a bare 500; a number, string or array was
    // refused as missing max_tokens).
    if (!isJsonObject(req)) {
      return c.json({ type: 'error', error: { type: 'invalid_request_error', message: NOT_A_JSON_OBJECT } }, 400)
    }
    // A model that is not a string threw on the first string method below or in the router (the claude- prefix check,
    // the remote-id parse, the name match): a bare 500 from Hono's default handler instead of the API's own 400.
    if (req.model != null && typeof req.model !== 'string') {
      return c.json({ type: 'error', error: { type: 'invalid_request_error', message: 'model must be a string.' } }, 400)
    }
    // Claude Code's gateway model discovery only keeps /v1/models ids that start with
    // `claude`/`anthropic`, so we advertise local models as `claude-<key>` (see /v1/models
    // below). Strip that prefix in-place so both the router AND the outbound engine request
    // (mapToOpenAI reads req.model again) use the real key. The alias is only ever advertised
    // when gateway.autoSwap is on (see /v1/models below), so routing here still honors the
    // user's global auto-swap preference like every other request.
    if (req.model?.startsWith('claude-')) req.model = req.model.slice(7)
    // Ahead of everything below that walks the messages or the tools (the server-tool path included).
    const shapeError = anthropicShapeError(req)
    if (shapeError) return c.json({ type: 'error', error: { type: 'invalid_request_error', message: shapeError } }, 400)

    // ── Anthropic SERVER-side tools (see server-tools.ts) ──────────────────────
    // Claude Code's WebSearch executes by calling US back with a `web_search_*` server tool and
    // reading `web_search_tool_result` blocks off the reply. We are the provider, so we run the
    // search — TurboLLM's own configured provider, the same one the in-app agent uses. Before
    // this, the server tool was forwarded to the engine as a function with no parameters and the
    // CLI got `results: []` with no error: web search silently returned nothing, every time.
    //
    // Handled here, ahead of routing and max_tokens validation, because none of that applies: no
    // engine request is made, so a search works even with no model loaded and can't be refused by
    // a max_tokens cap that was never going to be spent.
    // Gated on this being the CLI's own nested SEARCH call (the server tool is the request's ONLY
    // tool), not merely on a web-search tool being present. Intercepting on presence alone hijacks
    // an ordinary agentic turn that offers the model search alongside its real tools — it would be
    // answered with raw results and never reach the model. Caught in pre-release review.
    const serverTool = isNestedSearchRequest(req.tools) ? findServerTool(req.tools) : null
    if (serverTool?.kind === 'web_search') {
      const query = extractSearchQuery(req)
      const searchCfg = d.store.read().tools.search
      const blocks = await runWebSearchServerTool(query, serverTool, searchCfg)
      const searchModel = req.model ?? 'local'
      if (req.stream) {
        return streamSSE(c, async (stream) => {
          for (const evt of serverToolSseEvents(searchModel, blocks)) {
            await stream.writeSSE({ event: evt.event, data: evt.data })
          }
        })
      }
      return c.json(serverToolMessage(searchModel, blocks))
    }

    // Terminal-agent thinking-budget override (ADR-284) — the composer's ThinkingBudgetSlider
    // for a terminal-agent session (TerminalToolbar.tsx) has no text turn of its own to attach
    // this to, so it's enforced here instead: whatever the daemon has stored for this session
    // (session-auth.ts, set via PATCH .../thinking-budget) wins over whatever Claude Code itself
    // sent, live, every request — no CLI restart involved. Only touches requests whose presented
    // token resolves to a Code session with an override actually set; every other client
    // (including a manually-run `turbollm launch claude`) is completely unaffected.
    const { token: anthropicToken, codeSessionId: anthropicCodeSessionId } = resolveCodeSession(c)
    const anthropicHarness = resolveHarness(c, d, 'anthropic')
    /** The session's slider is at "Off" (0) — applied to the mapped body below, see there. */
    let thinkingOff = false
    /** The session's reasoning-effort override — applied to the mapped body below, see there. */
    let effortOverride: ReturnType<typeof sessionAuth.getReasoningEffortForToken> = null
    if (anthropicCodeSessionId) {
      // Coding-activity attribution, confirm half (see commitConfirmedCodeToolCalls): this
      // request's own history is what tells the daemon whether the edits it watched the engine
      // ask for on an earlier turn actually landed. Read here, before the request is touched in
      // any way, so it happens for every real turn including ones that later fail to route or
      // never reach the engine at all.
      commitConfirmedCodeToolCalls(d, anthropicCodeSessionId, req)
      const override = sessionAuth.getThinkingBudgetForToken(anthropicToken)
      if (override !== null) {
        req.thinking = override > 0 ? { type: 'enabled', budget_tokens: override } : undefined
        thinkingOff = override === 0
      }
      effortOverride = sessionAuth.getReasoningEffortForToken(anthropicToken)
    }

    if (!req.max_tokens) {
      return c.json(
        { type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens is required.' } },
        400,
      )
    }
    // A user turn of only blocks the mapping cannot send (a PDF document, an empty content array) vanished from the
    // engine's request, which then ended on the turn before it. The turn the reply answers is refused here when it
    // holds nothing else, naming the block, before any routing (beside anything sendable, or in an earlier turn, the
    // block goes as a note); an empty turn anywhere too.
    const contentError = anthropicContentError(req)
    if (contentError) return c.json({ type: 'error', error: { type: 'invalid_request_error', message: contentError } }, 400)
    // Enforce the global "max response tokens" cap on external (Claude Code) traffic.
    const maxLimit = d.store.read().modelDefaults.maxTokens ?? 0
    req.max_tokens = clampMaxTokens(req.max_tokens, maxLimit) ?? req.max_tokens

    // A text classification model never chats (ADR-434 (f), ADR-444); refuse before route() could auto-swap it in.
    const requestedEntry = d.modelRouter.targetEntry(req.model ?? '')
    if (requestedEntry && isTextClassifier(requestedEntry)) {
      const { message } = wrongEndpointRefusal(requestedEntry, 'chat')
      return c.json({ type: 'error', error: { type: 'invalid_request_error', message } }, 400)
    }

    // Route to the requested model — may trigger an auto-swap (v0.6.0).
    const routeResult = await d.modelRouter.route(req.model ?? '')
    if ('status' in routeResult) {
      // Claude Code retries any 5xx up to 10 times unless told not to, and each retry of a model that fails to load
      // evicts what was loaded and runs the whole failing load again. Only a refusal a retry cannot help says so: one
      // that clears by itself (a model still loading, ComfyUI's queue, a link still connecting) is left retryable.
      if (routeResult.permanent) c.header('x-should-retry', 'false')
      setRetryAfter(c, routeResult)
      return c.json(
        { type: 'error', error: { type: 'api_error', message: routeResult.message } },
        routeResult.status,
      )
    }
    const target = routeResult.target
    /** Turbo Link (ADR-376): set only when the caller asked for `<machine>/<model>` and the
     *  router resolved it to an online linked host. Everything below stays structurally
     *  identical — only the URL, the headers and the outbound model id differ. */
    const remote = routeResult.remote
    const serving = servingEngine(d, routeResult)

    const status = d.manager.status()
    // A remote answer must be labelled with the model the CALLER asked for. The local
    // manager's loaded model is a different model on a different machine, and reporting it
    // here would name the wrong weights in the response.
    // A pool slot's model is named by the route (routeResult.modelName), not by the primary — which may hold a
    // different model, or an embedding model the chat request never touched.
    const modelName = remote
      ? (req.model ?? 'remote')
      : routeResult.modelName ?? (status.state === 'running' ? (status.model?.name ?? req.model ?? 'local') : (req.model ?? 'local'))

    // ── Agent behaviour scaffolding for external coding CLIs (see agent-guidance.ts) ──────
    // Loop detection/breaking, search-on-repeated-failure, and version+docs-before-a-dependency
    // all lived inside the in-process pi agent, so the terminal-agent CLI had none of them. They
    // are reconstructed here from the request's own history and applied to `req` before
    // translation. Gated on the request actually declaring tools: that is what distinguishes an
    // agentic client from someone pointing a plain chat app at the gateway, who has no tool loop
    // to break and did not ask for a coding agent's rules.
    // Real request origin (e.g. http://127.0.0.1:<port>), the same technique the /v1/* pass-through
    // route below already uses (`new URL(c.req.url)`) — this is exactly the base URL the CLI itself
    // is connected to, so the routine-creation hint (agent-guidance.ts) never names a wrong or
    // placeholder port.
    const requestOrigin = new URL(c.req.url).origin
    const guidance = req.tools?.length ? applyAgentGuidance(req, requestOrigin) : null

    const oaiBody = mapToOpenAI(req)
    // "Off" must be said explicitly, the same way every other "off" in the daemon says it. With
    // `req.thinking` merely cleared, mapToOpenAI sends no budget at all — which is how "unlimited"
    // is spelled — so the slider's Off removed every thinking limit instead of disabling thinking.
    if (thinkingOff) {
      oaiBody.thinking_budget_tokens = 0
      oaiBody.chat_template_kwargs = { ...(oaiBody.chat_template_kwargs as Record<string, unknown> ?? {}), enable_thinking: false }
    }
    // Terminal-agent reasoning-effort override (same mechanism as the thinking-budget one
    // above) — no equivalent field exists on the Anthropic-shaped `req`/mapToOpenAI, so this
    // is injected into the already-mapped OpenAI-shaped body's chat_template_kwargs instead.
    // 'off' collapses onto enable_thinking/thinking_budget_tokens instead of the literal
    // string "off" — see reasoning-effort.ts.
    // A level (low/medium/xhigh) says how hard to think, not whether: thinking turned off, by the client's own
    // {type:'disabled'} (mapToOpenAI's budget 0 plus enable_thinking false) or by the slider's Off, stays off, and the
    // level is not sent beside it. A level used to replace the client's 'disabled' with thinking on the default budget,
    // and the web used to set one for every terminal session it opened (its default xhigh, the template's own default),
    // so Claude Code's off never reached the engine from a terminal opened there. It now sets one only when the user
    // chose a level for a model that shows the control (CodeSessionScreen.tsx); the rule stands for that level.
    const thinkingIsOff = thinkingOff || req.thinking?.type === 'disabled'
    if (effortOverride === 'off') {
      oaiBody.thinking_budget_tokens = 0
      oaiBody.chat_template_kwargs = { ...(oaiBody.chat_template_kwargs as Record<string, unknown> ?? {}), enable_thinking: false }
    } else if (effortOverride !== null && !thinkingIsOff) {
      // Fitted to the model this request reaches, per request: the stored override stays as the user set it.
      const fitted = fitReasoningEffort(effortOverride, reasoningLevelsOfTarget(d, routeResult, requestedEntry))
      if (fitted) oaiBody.chat_template_kwargs = { ...(oaiBody.chat_template_kwargs as Record<string, unknown> ?? {}), reasoning_effort: fitted }
    }
    // The hard half of the loop breaker. pi refuses to EXECUTE the repeated call; the gateway is
    // not in an external CLI's execution path, so the equivalent lever is denying tool calls for
    // this one reply — the model physically cannot emit the same call a seventh time and has to
    // answer in text, which ends the loop.
    if (guidance?.forceTextOnly) oaiBody.tool_choice = 'none'
    // mlx-lm / vLLM serve under a fixed alias and reject the client's model id; mlx-vlm
    // instead requires the real currently-loaded model path in the field. Either way,
    // rewrite the outbound field (routing above already used the original id). No-op
    // for llama.cpp and its forks, which ignore the field entirely.
    // A remote request is aliased by the HOST's engine, not this one: the host runs the same
    // gatewayV1Handler behind its façade and applies its own engineModelAlias there. What it
    // needs from us is the unqualified key it advertised — `<machine>/` prefixed, it would name
    // no machine the host knows and silently fall back to whatever the host has loaded.
    if (remote) {
      (oaiBody as Record<string, unknown>).model = remote.modelKey
    } else {
      // Shaped for the engine the router actually sent this to: a pool slot's, else the primary's.
      const localKind = routeResult.engineKind ?? servingEngineKind(d)
      const oaiAlias = engineModelAlias(localKind, routeResult.modelPath ?? d.manager.currentOpts()?.modelPath)
      if (oaiAlias) (oaiBody as Record<string, unknown>).model = oaiAlias
      // LiteRT-LM reads thinking as a top-level reasoning_effort (shapeForEngine). Claude Code's {type:'adaptive'} (its
      // default request) leaves thinking to the model: mapToOpenAI's half-of-max_tokens budget, there for llama.cpp's
      // sampler, would read as thinking on, so it is not sent, and the bundle's template decides. {type:'enabled'} with
      // no budget is thinking on, without that cap.
      if (localKind === 'litert-lm' && req.thinking && req.thinking.type !== 'disabled') {
        const asked = req.thinking.budget_tokens
        if (!(Number.isFinite(asked) && (asked ?? 0) > 0)) {
          delete oaiBody.thinking_budget_tokens
          if (req.thinking.type === 'enabled') {
            oaiBody.chat_template_kwargs = { ...(oaiBody.chat_template_kwargs as Record<string, unknown> ?? {}), enable_thinking: true }
          }
        }
      }
      // mapToOpenAI emits `max_tokens`, which LiteRT-LM ignores (see applyEngineTokenLimit).
      shapeForEngine(localKind, oaiBody as Record<string, unknown>)
      // A forced tool call (tool_choice any or a named tool) LiteRT-LM cannot make: refused as its Android server does.
      const forced = localKind === 'litert-lm' ? litertLmForcedToolChoiceError(oaiBody as Record<string, unknown>) : undefined
      if (forced) return c.json({ type: 'error', error: { type: 'invalid_request_error', message: forced } }, 400)
      // What `serve` does not apply is named, in the Anthropic spelling for stop strings; and a Min P on the Android
      // app's server too, whose own X-Unapplied-Parameters names it in a reply this route never relays (ownReply).
      const unapplied = localKind === 'litert-lm'
        ? unappliedNote(litertLmUnappliedParameters(oaiBody as Record<string, unknown>, { ownReply: true }).map((f) => (f === 'stop' ? 'stop_sequences' : f)), oaiBody.model)
        : undefined
      if (unapplied) c.header('X-Unapplied-Parameters', unapplied)
    }

    // ── Concurrency: never exceed the engine's own slot count ─────────────────
    // Claude Code fans out background subagents, each of which is a full, independent request to
    // this endpoint. Before this, gateway traffic did not touch the gate at all (only chat's
    // autotitle, memory and the in-process pi agent did), so N subagents hit a `--parallel 1`
    // llama-server together. That is worse than it sounds: the requests do not just queue, they
    // evict each other's cached prompt prefix, so every one of them re-prefills from scratch —
    // and each waits on a held-open HTTP connection that Claude Code's own 300s timeout is
    // counting against.
    //
    // 'bg' priority: external agent traffic must yield to anything the user is waiting on
    // in-app. The client's own abort signal is passed so a cancelled turn stops waiting
    // immediately instead of holding its place in the queue.
    // Queue timeout deliberately far above the client's own: `cli-launch.ts` sets
    // ANTHROPIC_TIMEOUT to 300s, so in practice the CLIENT gives up first and its abort unqueues
    // this wait cleanly. That makes the timeout a leak-detector (gate.ts's original purpose)
    // rather than something a legitimately-queued subagent can trip.

    // Propagate client cancellation to the engine: if Claude Code drops this turn, the
    // upstream request is aborted instead of running to completion and queuing behind
    // the engine's slots forever.
    const ac = clientAbort(c)

    /** TELEMETRY ATTRIBUTION (spec §5.6): when `remote` is set this machine is the PEER —
     *  it took the click and forwarded the request, but the host is what ran the tokens, and
     *  the host reports it (`link/link-routes.ts`'s `reportServed`). Nothing on this branch
     *  may emit an inference or engine event for the same generation: doing so double-counts
     *  every federated generation and corrupts every funnel derived from it, by a factor that
     *  grows with the number of linked machines. `ui_action` is the mirror image and stays
     *  with the peer, where the click actually happened. `link-routes.telemetry.test.ts`
     *  asserts both halves against one queue.
     *
     *  The single outbound call both branches below make — local engine or Turbo Link host.
     *  Defined once so the streaming and non-streaming paths cannot drift on which URL,
     *  which credential, or which abort signal a remote request uses. `ac.signal` is the
     *  same client-abort chain the local path already used, so invariant 6 (a client
     *  disconnect must reach the generator) holds identically across the link. */
    /** False for a federated request: THIS machine did not run the tokens, so none of its
     *  local bookkeeping may be written from them (final-review I-1 and I-4).
     *
     *  Three separate ledgers hang off this one flag, and all three were wrong before:
     *   - `generationStart/setLiveGen/recordCompletion` on the serving engine — the peer's engine card
     *     read "Generating…" while its own engine was idle or stopped, its session t/s
     *     averages were contaminated with another machine's numbers, and (because
     *     `hostIdleState` reads `sessionStats().activeRequests`) a peer that is ALSO a host
     *     to a third machine marked itself busy while merely proxying, blocking that third
     *     machine's legitimate wake.
     *   - `d.db.recordApiUsage` — the rows behind `db.gatewayDailyStats`, which
     *     `telemetry/runtime/daily-query-rollups.ts` emits as `gateway_daily`. The host
     *     records the same generation behind its façade through the same code, so every
     *     federated generation's requests and tokens landed on BOTH machines' rollup.
     *   - the `inference_served` event, already correct (host-only, link-routes.ts).
     *
     *  Spec §5.4's answer for the peer's own UI is the host's `/api/link/v1/status`, read
     *  over the link — never the peer writing the host's figures into its local manager. */
    const localAccounting = !remote

    const callUpstream = (): Promise<Response> => {
      const body = JSON.stringify(oaiBody)
      if (remote) {
        const headers = linkHeaders(remote, c.req.raw.headers)
        headers.set('content-type', 'application/json') // re-serialised body; never inherited
        return proxyStream(remote, '/v1/chat/completions', { method: 'POST', headers, body }, ac.signal)
      }
      const localKind = routeResult.engineKind ?? servingEngineKind(d)
      return fetch(`${target}/v1/chat/completions`, {
        method: 'POST',
        headers: engineRequestHeaders(localKind, new Headers({ 'Content-Type': 'application/json' }), undefined, target),
        body,
        signal: ac.signal,
      })
    }

    // ── Developer request log (issue #211 follow-up) ───────────────────────────────────────
    // Captured for LOCAL generations only — same `localAccounting` gate every other per-request
    // ledger in this function uses (manager stats, `db.recordApiUsage`), and for the identical
    // reason documented above `callUpstream`: a federated request is already captured once, on
    // the HOST's own gateway behind its façade (the host runs this exact handler). Logging it
    // again here would show every Turbo Link request twice, once per machine.
    //
    // Params/counts are extracted from `oaiBody` — the OUTBOUND, already-mapped request — not
    // the raw Anthropic-shaped `req`. That's deliberate: it's what the engine actually received
    // (after `mapToOpenAI`, agent-guidance nudges, and any thinking/reasoning-effort override),
    // which is what a developer debugging model behavior wants to see, and it puts both the
    // Anthropic and OpenAI-protocol capture sites on the same field names for one consistent
    // Requests table.
    const rlCfg = requestLogConfig(d)
    const captureRequestBodies = !!rlCfg.captureBodies
    const logId = localAccounting && d.requestLog && rlCfg.enabled
      ? d.requestLog.start({
          source: 'anthropic',
          harness: anthropicHarness,
          codeSessionId: anthropicCodeSessionId,
          modelKey: req.model ?? null,
          remote: null,
          stream: !!req.stream,
          params: extractParams(oaiBody as Record<string, unknown>),
          counts: summarizeRequest(oaiBody as Record<string, unknown>),
          ...(captureRequestBodies ? { requestBody: JSON.stringify(oaiBody) } : {}),
        })
      : null
    let logFinalized = false
    /** Every early-return path below must go through this, or the entry sits at `status: null`
     *  ("pending") forever in the UI. Idempotent — a second call is a no-op via `logFinalized`,
     *  so the `finally`-block fallback (client abort / engine crash mid-stream, below) can call
     *  it unconditionally without double-finalizing a request that already completed normally. */
    const finalizeLog = (result: RequestLogFinal): void => {
      if (!logId || logFinalized) return
      logFinalized = true
      d.requestLog!.finalize(logId, result)
    }

    if (req.stream) {
      // ── ADR-347: the gate wait above and the fetch() below are exactly as silent to the
      // client as the slow-prefill gap the keep-alive ping fix (ADR-342) closed — a Task-tool
      // sub-agent fanned out against a busy `--parallel 1` engine can queue behind
      // gate.acquire() for up to 600s with ZERO bytes reaching Claude Code, tripping its
      // idle-stream watchdog before generation even starts (plausibly the actual scenario
      // behind the founder's original report, caught in review on this same PR). Fixed by
      // opening the client's SSE connection and sending message_start FIRST — before queueing
      // at all — then pinging through both the queue wait and the fetch(), not just the
      // engine's own read loop the way the original fix did.
      const msgId = `msg_${randomUUID().replace(/-/g, '')}`
      return streamSSE(c, async (stream) => {
        let gateRelease: (() => void) | null = null
        let generationStarted = false
        // Client went away mid-stream (including while still queued or fetching) → abort so
        // nothing keeps waiting on a connection nobody will read the response of.
        stream.onAbort(() => ac.abort())
        const ping = () => stream.writeSSE({ event: 'ping', data: JSON.stringify({ type: 'ping' }) })
        // Outer catch-all: everything expected already writes its own well-formed SSE `error`
        // event and returns below — this only exists for whatever ISN'T expected (this callback
        // now does real work: gate/fetch/JSON, any of which could throw something new later). Not
        // using streamSSE's own `onError` third argument (hono/streaming): it unconditionally
        // ALSO writes its own `data: e.message` frame afterward — a bare string, not the
        // `{type:'error', error:{...}}` shape an Anthropic-protocol client expects — so passing
        // both would send two error events, one malformed.
        try {
          try {
            // A held stream sent its message_start when it opened (held-requests.ts).
            if (!afterHold) await stream.writeSSE(messageStartEvent(msgId, modelName))

            // A REMOTE generation touches no local engine, so it must not take one of this
            // machine's engine slots (final-review I-3). The gate is sized to the LOCAL
            // engine's `--parallel` count (the routed engine's own, `servingEngine`); on a laptop with a `--parallel 1` model loaded,
            // gating remote traffic here serialises the workstation's GPU behind the
            // laptop's own work and, worst case, times out after 600 s while the host sits
            // idle — the exact configuration Turbo Link exists for.
            if (serving.gate && !remote) {
              try {
                // Never proceed un-slotted on failure — that would silently breach the very
                // limit this exists to enforce, and intermittently, which is worse than a clean
                // error. onOrphan: if the client is already gone by the time a slot grants (a
                // ping write failed first, below), the grant must still be released rather than
                // silently leaked — an un-drained release permanently shrinks the daemon's
                // effective engine concurrency by one for its whole remaining life (review-caught,
                // ADR-347 follow-up).
                gateRelease = await pingWhilePending(
                  serving.gate.acquire('bg', { signal: c.req.raw.signal, timeoutMs: gateAcquireTimeoutMs }),
                  ping,
                  pingIntervalMs,
                  (release) => release(),
                )
              } catch (e) {
                const { type, message } = classifyGateError(e)
                finalizeLog({ status: 503, error: { code: type, message } })
                await stream.writeSSE({ event: 'error', data: JSON.stringify({ type: 'error', error: { type, message } }) })
                return
              }
            }

            // Mark the completion in-flight so the engine card's live "Generating…" indicator
            // counts Claude-CLI (Anthropic-protocol) traffic too — paired with generationEnd in
            // the outer finally below (generationStarted guards it: never call generationEnd for
            // a start that never happened, e.g. a gate timeout above).
            // Remote: this machine's engine is not generating anything — see the
            // `localAccounting` note above `callUpstream`.
            if (localAccounting) {
              serving.manager.generationStart()
              generationStarted = true
            }

            // For terminal-agent usage attribution/stats (ADR-284) — wall-clock request
            // duration, the simplest signal available without touching streamToAnthropic's own
            // callback shape (it doesn't currently surface the engine's per-request timings the
            // way the OpenAI-shaped helpers below already do). An approximation, not a
            // literally-measured prefill/gen split.
            const requestStart = Date.now()
            let res: Response
            try {
              res = await pingWhilePending(
                callUpstream(),
                ping,
                pingIntervalMs,
                // No onOrphan: an orphaned Response has nothing to release — its body is simply
                // never read and gets garbage-collected, unlike gate.acquire()'s grant above.
              )
            } catch (e) {
              const { type, message } = classifyFetchError(e, ac)
              finalizeLog({ status: null, error: { code: type, message }, durationMs: Date.now() - requestStart })
              await stream.writeSSE({ event: 'error', data: JSON.stringify({ type: 'error', error: { type, message } }) })
              return
            }
            // Time-to-first-byte from the engine: an approximation of TTFT (prompt-processing
            // time), not a per-delta measurement — `streamToAnthropic` doesn't currently surface
            // the first content chunk's own arrival time. Close enough for a developer log;
            // llama.cpp-family engines send SSE headers once the first token is ready.
            const ttftMs = Date.now() - requestStart

            if (!res.ok || !res.body) {
              // Forward the engine's REAL status + whatever structured error it returned,
              // instead of flattening every distinct failure (bad request, model
              // incompatibility, overload, crash) to the same hardcoded 'api_error' — that
              // flattening is what made bugs #1-#4 in a Code session all read identically from
              // the terminal, with no way to tell them apart.
              const { message, type } = await describeEngineError(res, (t) => redactLocalPaths(d, t))
              finalizeLog({
                status: res.status, error: { code: type ?? anthropicErrorType(res.status), message },
                durationMs: Date.now() - requestStart,
              })
              await stream.writeSSE({
                event: 'error',
                data: JSON.stringify({ type: 'error', error: { type: type ?? anthropicErrorType(res.status), message } }),
              })
              return
            }

            // Record session stats (B4) from the final usage the generator observes.
            // Fail-safe: the callback is only invoked best-effort and swallows nothing
            // that affects the client stream.
            const gen = streamToAnthropic(res.body, modelName, msgId, {
              onUsage: (u) => {
                if (!localAccounting) return
                try {
                  // The engine's own per-phase rates now ride along (ADR-300). This path —
                  // Anthropic streaming, i.e. every Claude Code request — was the one place
                  // that passed NO timings at all, so the engine card fell back to whatever the
                  // last non-gateway request left behind and a terminal-agent session's stats
                  // row had to divide both token counts by one wall-clock, reading decode ~6x
                  // too low.
                  serving.manager.recordCompletion({
                    inputTokens: u.inputTokens, outputTokens: u.outputTokens,
                    promptTps: u.promptTps, genTps: u.genTps,
                  })
                  // Durable counterpart to the ephemeral session counter above (GitHub #71) —
                  // the session counter resets on engine restart and was never
                  // persisted/surfaced.
                  d.db.recordApiUsage({
                    source: 'anthropic', modelKey: req.model ?? null, promptTokens: u.inputTokens, genTokens: u.outputTokens,
                    codeSessionId: anthropicCodeSessionId, durationMs: Date.now() - requestStart,
                    promptTps: u.promptTps, genTps: u.genTps, harness: anthropicHarness,
                  })
                  // Developer request log — response BODY text is deliberately not captured on
                  // this path even with captureBodies on: `streamToAnthropic` re-emits
                  // Anthropic-shaped SSE from the engine's OpenAI-shaped stream and doesn't
                  // currently surface the reassembled text here. Metadata (params, tokens,
                  // timings, finish reason) is still fully captured. Full response-body capture
                  // is supported on the OpenAI-protocol path below, which already holds the raw
                  // bytes via `tee()`.
                  finalizeLog({
                    status: res.status, promptTokens: u.inputTokens, completionTokens: u.outputTokens,
                    promptTps: u.promptTps, genTps: u.genTps, ttftMs, durationMs: Date.now() - requestStart,
                  })
                } catch { /* swallow — stats are best-effort */ }
              },
              // Live per-request progress for the engine card (prefill % + token count),
              // so Claude Code traffic shows the same live row as in-app chat.
              onLive: (live) => {
                if (!localAccounting) return
                try { serving.manager.setLiveGen(live) } catch { /* best-effort */ }
              },
              // Coding-activity attribution for terminal-agent sessions — see
              // observeCodeSessionTurn. Nothing to attribute for any other client.
              onToolCalls: (calls) => {
                if (!anthropicCodeSessionId) return
                try { observeCodeSessionTurn(d, anthropicCodeSessionId, calls) } catch { /* swallow */ }
              },
              skipMessageStart: true, // already sent above, before the queue wait
              redact: (t) => redactLocalPaths(d, t),
            })
            // streamSSE flushes each chunk immediately through Node.js's HTTP layer.
            // Raw ReadableStream does not — chunks buffer until the response completes,
            // which makes Claude CLI (and any Anthropic-protocol client) appear "slow".
            for await (const evt of gen) {
              await stream.writeSSE({ event: evt.event, data: evt.data })
            }
          } finally {
            ac.abort() // also tear down the upstream on normal completion / write error
            if (generationStarted) serving.manager.generationEnd()
            gateRelease?.()
            // Fallback: if nothing above already finalized the log entry (a client disconnect
            // mid-stream, or an exception `streamToAnthropic`'s own callbacks never got a
            // chance to report), it must not sit at `status: null` forever — `finalizeLog` is
            // idempotent, so this is a no-op for every path that already finalized normally.
            finalizeLog({ status: null, error: { code: 'incomplete', message: 'Stream ended before a final usage report (client disconnect or engine error).' } })
          }
        } catch (e) {
          await stream.writeSSE({
            event: 'error',
            data: JSON.stringify({ type: 'error', error: { type: 'api_error', message: (e as Error)?.message || 'Internal gateway error.' } }),
          }).catch(() => {})
        }
      })
    }

    // ── Non-streaming: the client just waits for one whole response, so there's no
    // idle-connection watchdog to defeat — keeps the original un-pinged gate/fetch sequence. ──
    let gateRelease: (() => void) | null = null
    // Local engine slots are for local work only — see the streaming branch (I-3).
    if (serving.gate && localAccounting) {
      try {
        gateRelease = await serving.gate.acquire('bg', { signal: c.req.raw.signal, timeoutMs: gateAcquireTimeoutMs })
      } catch (e) {
        const { status, type, message } = classifyGateError(e)
        finalizeLog({ status, error: { code: type, message } })
        return c.json({ type: 'error', error: { type, message } }, status)
      }
    }

    // Paired with `endLocalGeneration` below so a remote request never starts, and never
    // ends, a generation on this machine's own manager (I-4).
    if (localAccounting) serving.manager.generationStart()
    const endLocalGeneration = () => { if (localAccounting) serving.manager.generationEnd() }
    const requestStart = Date.now()
    let res: Response
    try {
      res = await callUpstream()
    } catch (e) {
      endLocalGeneration()
      gateRelease?.()
      const { status, type, message } = classifyFetchError(e, ac)
      finalizeLog({ status, error: { code: type, message }, durationMs: Date.now() - requestStart })
      return c.json({ type: 'error', error: { type, message } }, status)
    }

    if (!res.ok || !res.body) {
      endLocalGeneration()
      gateRelease?.()
      // Forward the engine's REAL status + whatever structured error it returned, instead of
      // flattening every distinct failure (bad request, model incompatibility, overload, crash)
      // to the same hardcoded 500/'api_error' — that flattening is what made bugs #1-#4 in a
      // Code session all read identically from the terminal, with no way to tell them apart.
      const { message, type } = await describeEngineError(res, (t) => redactLocalPaths(d, t))
      finalizeLog({
        status: res.status, error: { code: type ?? anthropicErrorType(res.status), message },
        durationMs: Date.now() - requestStart,
      })
      // A linked host marks a refusal no retry can help with x-should-retry: false, as this route
      // does above. Pass it on, as gatewayV1Handler's relay does, or Claude Code runs the host's
      // failing load again on every retry.
      const shouldRetry = remote ? res.headers.get('x-should-retry') : null
      if (shouldRetry) c.header('x-should-retry', shouldRetry)
      return c.json(
        { type: 'error', error: { type: type ?? anthropicErrorType(res.status), message } },
        asClientStatus(res.status),
      )
    }

    try {
      const oaiRes = (await res.json()) as Record<string, unknown>
      // session stats (B4) + durable #71 record, fail-safe. Skipped for a remote answer:
      // the host already recorded this generation behind its façade, and recording it here
      // too is what double-counted every federated generation in `gateway_daily` (I-1).
      if (localAccounting) {
        recordOpenAiUsage(d, serving.manager, oaiRes, 'anthropic', req.model ?? null, anthropicCodeSessionId, Date.now() - requestStart, anthropicHarness)
      }
      // Same coding-activity attribution the streaming branch gets. A non-streaming turn has no
      // per-delta reassembly to do — the engine already hands back whole `arguments` strings —
      // but it must not be the one shape of terminal-agent turn that silently records nothing.
      // Wrapped like the streaming branch's callback: `openAiToolCalls(oaiRes)` is evaluated as
      // an ARGUMENT, i.e. before the callee's own try, so its containment has to live out here
      // — this block has no catch of its own and a throw would reach the client as a bodyless
      // 500 in place of a perfectly good answer the engine already produced.
      if (anthropicCodeSessionId) {
        try { observeCodeSessionTurn(d, anthropicCodeSessionId, openAiToolCalls(oaiRes)) } catch { /* swallow */ }
      }
      const usage = oaiRes.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined
      finalizeLog({
        status: res.status,
        promptTokens: usage?.prompt_tokens, completionTokens: usage?.completion_tokens,
        durationMs: Date.now() - requestStart,
        finishReason: (oaiRes.choices as Array<{ finish_reason?: string }> | undefined)?.[0]?.finish_reason ?? null,
        responseBody: captureRequestBodies ? JSON.stringify(oaiRes) : undefined,
      })
      return c.json(mapFromOpenAI(oaiRes, modelName))
    } catch (e) {
      finalizeLog({ status: null, error: { code: 'internal_error', message: (e as Error)?.message || 'Failed to parse the engine response.' }, durationMs: Date.now() - requestStart })
      throw e
    } finally {
      endLocalGeneration()
      gateRelease?.()
    }
  }
  app.post('/v1/messages', (c) => handleMessages(c))

  // ── POST /v1/messages/count_tokens (spec 06 §2) ───────────────────────────

  app.post('/v1/messages/count_tokens', async (c) => {
    let req: AnthropicRequest
    try {
      req = (await c.req.json()) as AnthropicRequest
    } catch {
      req = { messages: [] }
    }
    // JSON that is not an object threw in mapToOpenAI below (null at its first field read, the rest at its messages
    // loop): a bare 500 from Hono's default handler. Refused as /v1/messages refuses it; JSON that does not parse is
    // still counted as no messages.
    if (!isJsonObject(req)) {
      return c.json({ type: 'error', error: { type: 'invalid_request_error', message: NOT_A_JSON_OBJECT } }, 400)
    }
    const contentError = anthropicContentError(req)
    if (contentError) return c.json({ type: 'error', error: { type: 'invalid_request_error', message: contentError } }, 400)

    const target = d.manager.target()
    // The system text /v1/messages adds to a request with tools is part of what the engine reads, so it is counted.
    if (req.tools?.length) applyAgentGuidance(req, new URL(c.req.url).origin)
    const oaiBody = mapToOpenAI(req)
    const { messages, tools, tool_choice, chat_template_kwargs } = oaiBody
    // What is counted when the engine gives no templated prompt: the text, past tool calls and tool definitions.
    const rawText = [...(messages as Array<Record<string, unknown>>).flatMap((m) => [m.content, m.tool_calls]), tools]
      .filter((x) => x !== undefined)
      .map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
      .join('\n')
    let promptText = rawText
    let templated = false

    // The in-app SDK engine serves no /tokenize in this version, so its count is the estimate.
    if (target && servingEngineKind(d) !== 'turbollm-sdk') {
      const post = (path: string, body: Record<string, unknown>) => fetch(`${target}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      })
      // llama-server renders the messages and tools with the model's chat template here, as for a reply. An engine
      // without the route, or a template that refuses the request, leaves the raw text. An image keeps it too: the
      // templated prompt holds only a marker for it, which would count a whole image as a few tokens.
      if (!carriesImage(oaiBody)) {
        try {
          const r = await post('/apply-template', { messages, tools, tool_choice, chat_template_kwargs })
          const prompt = r.ok ? ((await r.json()) as { prompt?: unknown }).prompt : undefined
          if (typeof prompt === 'string') {
            promptText = prompt
            templated = true
          }
        } catch {
          // count the raw text
        }
      }
      try {
        // add_special adds the BOS, as llama-server does when it tokenizes a templated prompt for a reply.
        const r = await post('/tokenize', { content: promptText, add_special: templated })
        if (r.ok) {
          const data = (await r.json()) as { tokens?: number[] }
          if (data.tokens) return c.json({ input_tokens: data.tokens.length })
        }
      } catch {
        // fall through to estimate
      }
    }

    return c.json({ input_tokens: Math.ceil(promptText.length / 3.5) })
  })

  // ── /v1/* OpenAI pass-through (spec 06 §1) ────────────────────────────────
  //
  // The handler body lives in the exported gatewayV1Handler below rather than inline,
  // because the Turbo Link façade (link/link-routes.ts) mounts the SAME function behind
  // its capability gate. A second copy over there is exactly the fork the façade exists
  // to avoid — this codebase has already paid once for two implementations of one idea
  // drifting apart (admin probe() vs LinkManager.probeOnce).

  app.all('/v1/*', (c) => gatewayV1Handler(c, d, { clientIdleMs: opts.clientIdleMs, pingIntervalMs, gateAcquireTimeoutMs: opts.gateAcquireTimeoutMs }))
}

/** Overrides for a caller that is NOT the public /v1/* mount. */
export interface GatewayV1Options {
  /** The /v1 path to act on, when the request arrived under a different prefix. The
   *  façade's POST /api/link/v1/chat/completions passes '/v1/chat/completions': without
   *  it this handler would see a non-chat path, skip every chat-specific step, and
   *  proxy the peer's request to <engine>/api/link/v1/chat/completions. */
  pathname?: string
  /** Where the request came from. 'link' means a Turbo Link peer: it must NOT count as
   *  the OWNER touching their own machine (host-idle.ts), or one peer's request would
   *  block the next peer's wake for the whole idle grace window. Defaults to 'local'. */
  origin?: 'local' | 'link'
  /** Test override for CLIENT_IDLE_MS. */
  clientIdleMs?: number
  /** The keep-alive cadence of a held stream (GatewayOptions.pingIntervalMs). */
  pingIntervalMs?: number
  /** The engine-slot wait of a chat completion (GatewayOptions.gateAcquireTimeoutMs); 600 s when absent. */
  gateAcquireTimeoutMs?: number
  /** The request was held while media generation had the GPU and runs now (held-requests.ts): not held again. */
  afterHold?: boolean
}

/** Hop-by-hop headers (RFC 9110 §7.6.1): each describes one connection, the client's to us or ours to the engine,
 *  so the pass-through forwards none of them in either direction. */
const HOP_BY_HOP = ['connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection']

/** The header names a Connection value lists, which are hop-by-hop too (RFC 9110 §7.6.1). Only valid names: Headers
 *  throws on any other, and a garbled value must not turn the request into a 500. */
function connectionNamed(headers: Headers): string[] {
  return (headers.get('connection') ?? '').split(',').map((t) => t.trim().toLowerCase()).filter((t) => /^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(t))
}

/** True when any message of an OpenAI chat body holds an `image_url` part. */
function carriesImage(body: Record<string, unknown>): boolean {
  const messages = Array.isArray(body.messages) ? body.messages : []
  return messages.some((m) => Array.isArray(m?.content) && m.content.some(isImagePart))
}

function isImagePart(part: unknown): boolean {
  return isJsonObject(part) && part.type === 'image_url'
}

/** Removes every field that offers the engine tools, the legacy `functions` spelling included. */
function withholdTools(body: Record<string, unknown>): void {
  delete body.tools
  delete body.tool_choice
  delete body.functions
}

/** The models and sets of unapplied request fields logged (unappliedNote), so each is logged once. */
const unappliedLogged = new Set<string>()

/** The X-Unapplied-Parameters value for request fields a LiteRT-LM model's server does not apply (`litert-lm serve`:
 *  min_p, stop and the penalties; litertLmUnappliedParameters), logged once per model and set of fields: an API
 *  client's own went nowhere, and nothing said so. The Android app's server sends the same header for min_p, which
 *  /v1/messages, writing its own reply, names itself. Undefined when none. */
function unappliedNote(fields: string[], model: unknown): string | undefined {
  if (fields.length === 0) return undefined
  const value = fields.join(', ')
  const key = `${String(model)}|${value}`
  if (!unappliedLogged.has(key)) {
    unappliedLogged.add(key)
    console.log(`[gateway] LiteRT-LM does not apply ${value} to ${String(model)} (X-Unapplied-Parameters)`)
  }
  return value
}

/** An engine response's headers as relayed to the client: without its hop-by-hop headers. llama-server's
 *  `Connection: close` and `Keep-Alive` described its socket to us, and relayed they closed the client's own
 *  keep-alive connection to the gateway. */
function relayedHeaders(res: Response): Headers {
  const headers = new Headers(res.headers)
  for (const h of HOP_BY_HOP) headers.delete(h)
  return headers
}

/** The whole /v1/* surface: GET /v1/models synthesis, POST /v1/chat/completions (body
 *  rewrite, auto-swap routing, engine gate, usage accounting), and plain pass-through for
 *  everything else. Extracted verbatim from the inline registration above so the Turbo Link
 *  façade routes a peer through the identical code path a local client takes. */
export async function gatewayV1Handler(c: Context, d: Deps, opts: GatewayV1Options = {}): Promise<Response> {
  const url = new URL(c.req.url)
  // Every decision below keys off the /v1 path, not off the URL the client actually hit —
  // see GatewayV1Options.pathname. Defaults to the real one, so the public mount is unchanged.
  const pathname = opts.pathname ?? url.pathname

  // /v1/images/... and /v1/videos[/...]: media generation's OpenAI-compatible API (media-generation/api, MGAP-C-001),
  // answered by TurboLLM before any engine is chosen. Not on the Turbo Link façade, which forwards jobs its own way.
  const mediaRoute = opts.origin === 'link' ? null : routeMediaApi(c.req.method, pathname)
  if (mediaRoute && isKeylessCrossSite(c, d)) {
    return c.json({ error: { type: 'forbidden', code: 'forbidden', message: 'Cross-site request refused. Send an API key to use this from another site.' } }, 403)
  }
  if (mediaRoute) return handleMediaApi(c, d, mediaRoute)

  // POST /v1/classify, /v1/rerank and /v1/systemone (Jev models, ADR-434 (d), ADR-439) live in their own
  // modules and are dispatched here rather than registered as Hono routes: the Turbo Link façade mounts this
  // same handler, and a separately registered route is the registration-order bug class of ADR-421.
  const jevEndpoint = jevEndpointFor(c.req.method, pathname)
  if (jevEndpoint) return handleJevRequest(c, d, jevEndpoint, opts)

  // POST /v1/audio/transcriptions and /v1/audio/translations: whisper.cpp answers them when speech-to-text is set up
  // on this machine (audio-endpoints.ts). Otherwise, and for a Turbo Link peer (whose own daemon transcribes for it),
  // they fall through to the engine as they always have.
  const audioEndpoint = opts.origin === 'link' ? null : audioEndpointFor(c.req.method, pathname)
  if (audioEndpoint && d.voice?.available()) return handleAudioRequest(c, d, audioEndpoint)

  // A chat completion or embeddings request while media generation has the GPU waits for it (held-requests.ts).
  const resume = (ctx: Context) => gatewayV1Handler(ctx, d, { ...opts, afterHold: true })
  const heldRequest = opts.afterHold ? null : await v1HeldRequest(c, d, pathname, opts.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS, resume)
  const held = heldRequest && (await heldAnswer(c, d, heldRequest))
  if (held) return held

  // GET /v1/models: synthesise the list from the local library (not just the loaded model),
  // regardless of whether an engine is running — real key entries for OpenAI-style
  // consumers. The `claude-<key>` alias (whose id passes Claude Code's
  // discovery filter — it keeps only claude*/anthropic* ids — and which /v1/messages
  // strips back to the real key before routing) is only added when gateway.autoSwap is
  // on: picking a model from Claude Code's /model always requires a swap, so advertising
  // it while auto-swap is off would let the user pick a model that silently never loads.
  // A text classification model (Jev or Laya) is marked `kind: "jev"` / `kind: "laya"` with
  // `task: "text-classification"` and gets no alias: it never chats, so Claude Code can't use it.
  // A model the selected engine is not expected to run is left out, as the Models screen and the pickers leave it out
  // (registry.ts unlistedForLoading), unless Settings shows every engine's models or the model is running (route()
  // serves a running model before any check). Listed, with its alias, it was a pick the auto-swap refuses with a
  // permanent 503: a .litertlm model under llama.cpp in Claude Code's /model failed every turn.
  if (c.req.method === 'GET' && pathname === '/v1/models') {
    const cfg = d.store.read()
    const autoSwap = cfg.gateway.autoSwap
    const unlisted = unlistedForLoading(cfg.showAllEngineModels, d.registry)
    const running = d.modelRouter.loadedModelKeys()
    const listed = d.scanner.list().models.filter((m) => running.has(m.key) || running.has(m.path) || !unlisted(m))
    const data: Array<Record<string, unknown>> = listed.flatMap((m) => [
      { id: m.key, object: 'model', owned_by: 'turbollm', ...textClassifierListing(m) },
      ...(autoSwap && !isTextClassifier(m) ? [{ id: `claude-${m.key}`, object: 'model', display_name: `${m.name} — TurboLLM` }] : []),
    ])
    // Turbo Link (ADR-376 §1 decision 7): every model on every ONLINE linked host, under
    // its qualified `<machine>/<model>` id — the exact id ModelRouter.resolveRemote routes
    // on. Local ids above are untouched and stay bare; the qualifier is the only signal
    // that a request is remote, so there is no migration and nothing is renamed.
    //
    // `RemoteCatalog.models()` is what makes "an offline link contributes nothing" true:
    // it re-reads each link's LIVE status on every call, so a machine that dropped stops
    // being advertised immediately rather than at the next poll. A listed-but-unusable
    // model is worse than an absent one — the user picks it and every prompt 503s.
    //
    // Deliberately NOT gated on `autoSwap`: that gate exists because picking a local model
    // from a harness's picker always costs a local swap. A remote model costs none — it
    // runs on the other machine — so the user's local auto-swap preference has no bearing
    // on whether it can be offered.
    for (const row of d.remoteCatalog?.models() ?? []) {
      data.push({
        id: formatRemoteId(row.machine, row.model.key),
        object: 'model',
        owned_by: 'turbollm-link',
        display_name: `${row.model.name} — ${row.machine}`,
      })
    }
    return c.json({ object: 'list', data })
  }

  const isChat = c.req.method === 'POST' && pathname === '/v1/chat/completions'
  // Embeddings requests carry their own `model` field too, and an embedding model always
  // lives in its own pool slot (ModelRouter.doLoad's needsNewSlot) — it must route on that
  // field the same way chat does, or it silently falls back to whatever the primary chat
  // manager has loaded (which was never started with `--embeddings`) and 501s.
  const isEmbeddings = c.req.method === 'POST' && pathname === '/v1/embeddings'
  // What "the owner is using this machine" means for wake gating (host-idle.ts): a real
  // generation request from a local client. A Turbo Link peer routed through this same
  // function is explicitly NOT that — see GatewayV1Options.origin.
  if (isChat && opts.origin !== 'link') noteLocalActivity()

  // For chat completions: parse the body to extract the model field for
  // auto-swap routing (v0.6.0) and to apply the max_tokens cap if set.
  // For embeddings: parse only to read `model` for routing — the buffered text (not a
  // re-serialization) is what actually gets forwarded below, byte-for-byte.
  // For all other endpoints: skip body parsing and pass through untouched.
  let parsedBody: Record<string, unknown> | null = null
  let embeddingsBodyText: string | null = null
  // Undefined when the body was not read.
  let parsedJson: unknown
  // A body that is not JSON is refused here: a chat one was sent on as an empty body, and the engine's parse error for
  // either came back as a 500, which a client retries.
  try {
    if (isChat) parsedJson = await c.req.json()
    else if (isEmbeddings) parsedJson = JSON.parse((embeddingsBodyText = await c.req.text()))
  } catch {
    return c.json({ error: { message: 'Invalid JSON body.', type: 'invalid_request_error', code: 'invalid_json' } }, 400)
  }
  // JSON that is not an object: a number, string or boolean threw at the chat body's first `in` test (a bare 500 from
  // Hono's default handler), and a chat null or array, or any of them for embeddings, was sent on to the engine (a chat
  // null as an empty body).
  if (parsedJson !== undefined && !isJsonObject(parsedJson)) {
    return c.json({ error: { message: NOT_A_JSON_OBJECT, type: 'invalid_request_error', code: 'invalid_type' } }, 400)
  }
  if (parsedJson !== undefined) parsedBody = parsedJson as Record<string, unknown>
  // A null message or tool threw in the agent scaffolding below: a bare 500.
  if (isChat && [parsedBody?.messages, parsedBody?.tools].some((list) => Array.isArray(list) && list.includes(null))) {
    return c.json({ error: { message: '`messages` and `tools` must not hold null entries.', type: 'invalid_request_error', code: 'invalid_type' } }, 400)
  }
  const { token: chatToken, codeSessionId: chatCodeSessionId } = resolveCodeSession(c)
  const chatHarness = resolveHarness(c, d, 'openai')

  // ── Agent scaffolding + coding-activity attribution for OPENAI-protocol harnesses ──────────
  // Everything below this comment used to exist only on /v1/messages, i.e. only for `claude`.
  // The split was never by agent — it was by PROTOCOL, so `pi`/`opencode`/DeepSeek Harness/
  // `kilo`/`openclaw`/`hermes` and every plain script silently ran without loop breaking,
  // search-on-repeated-failure, dependency discipline, the routine hint, or a tool-call
  // timeline. One adapter (openai-guidance.ts) reuses the SAME rules rather than forking them.
  //
  // `chatGuidance` is computed here (before the body is mutated below) but applied inside the
  // isChat body-rewrite block, so a non-chat passthrough pays nothing at all.
  // Built ONLY when something will actually read it. The view walks every message and JSON.parses
  // every historical tool call's `arguments`, synchronously on the daemon's single thread, once
  // per turn and growing with the conversation — pure waste for a plain chat client with no tools
  // and no Code session, which is exactly when both consumers below skip it.
  const chatNeedsView = isChat && !!parsedBody && (!!chatCodeSessionId || declaresTools(parsedBody))
  const chatView = chatNeedsView && parsedBody ? openAiRequestView(parsedBody) : null
  if (chatView && chatCodeSessionId) {
    // Confirm half of coding-activity attribution — the view's `tool_result` blocks are exactly
    // what this reads, so no second adapter is needed. Runs before the request is touched, for
    // the same reason as the Anthropic handler: it must happen for every real turn, including
    // ones that later fail to route or never reach the engine.
    commitConfirmedCodeToolCalls(d, chatCodeSessionId, chatView)
  }
  const chatGuidance = chatView && parsedBody && declaresTools(parsedBody)
    ? analyzeTurn(chatView, url.origin)
    : null

  // A model that is not a string threw in the router (the remote-id parse, the name match): a bare 500 from Hono's
  // default handler instead of the API's own 400. OpenAI's shape for a parameter of the wrong type.
  if ((isChat || isEmbeddings) && parsedBody?.model != null && typeof parsedBody.model !== 'string') {
    return c.json({ error: { message: 'model must be a string.', type: 'invalid_request_error', param: 'model', code: 'invalid_type' } }, 400)
  }
  const requestedModel = (isChat || isEmbeddings) ? ((parsedBody?.model as string | undefined) ?? '') : ''
  // A text classification model can neither chat nor embed (ADR-434 (f), ADR-444). Asked of targetEntry,
  // which loads nothing, so the refusal never swaps the model in first.
  const requestedEntry = (isChat || isEmbeddings) ? d.modelRouter.targetEntry(requestedModel, { embeddings: isEmbeddings }) : undefined
  if (isChat || isEmbeddings) {
    if (requestedEntry && isTextClassifier(requestedEntry)) {
      const { code, message } = wrongEndpointRefusal(requestedEntry, isChat ? 'chat' : 'embeddings')
      return c.json({ error: { type: 'invalid_request_error', code, message } }, 400)
    }
  }
  // A request for audio that its own body already makes unanswerable (a stream, a bad format, an MP3, an empty clip) is
  // refused here, before the router is asked for a model: it must not first unload one and load another.
  const audioRead = isChat && parsedBody && asksForAudioOutput(parsedBody) ? readAudioChatRequest(parsedBody) : null
  if (audioRead && 'error' in audioRead) return audioRefusalResponse(c, audioRead)
  if (isEmbeddings && embeddingsWithheldBeforeRouting(d, requestedModel)) return modelNotLoaded(c, EMBEDDINGS_REFUSAL)
  // An embeddings request reaches a running embedding model's pool slot even with auto-swap off (see the router).
  const routeResult = await d.modelRouter.route(requestedModel, { embeddings: isEmbeddings })
  if ('status' in routeResult) return modelNotLoaded(c, routeResult)
  const target = routeResult.target
  /** Turbo Link (ADR-376) — see the identical binding in the /v1/messages handler above. */
  const remote = routeResult.remote
  const serving = servingEngine(d, routeResult)
  // The primary can still run on the SDK after another engine was made active: routed there without a load, the SDK
  // would answer an empty 404.
  if (isEmbeddings && !remote && engineWithholdsEmbeddings(routeResult.engineKind ?? servingEngineKind(d))) {
    return modelNotLoaded(c, EMBEDDINGS_REFUSAL)
  }

  // Turbo Link is CHAT-only by design (ADR-376) — the comment below this block used to say
  // a qualified id could never even reach the remote branch for a non-chat endpoint, since
  // requestedModel was hardcoded to '' for everything but /v1/chat/completions. Making
  // /v1/embeddings read its own `model` field (the actual fix this function exists for) made
  // that comment's premise false for embeddings specifically: a qualified `<machine>/<model>`
  // id now resolves and would otherwise proxy straight through. Refused explicitly here,
  // before any of the link-chaining/header logic below runs, rather than silently expanding
  // what a link can be asked to do.
  if (remote && isEmbeddings) {
    return c.json(
      {
        error: {
          message: `'${requestedModel}' names a machine linked to this one. Turbo Link serves chat only — load the embedding model locally instead.`,
          type: 'invalid_request_error',
          code: 'link_embeddings_unsupported',
        },
      },
      400,
    )
  }

  // ── Links do not chain (ADR-376, "Rejected — links that chain") ───────────────────────
  // This function is mounted TWICE: publicly at /v1/*, and behind the host's own façade
  // (link-routes.ts, `origin: 'link'`). Without this guard, a peer sending
  // `model: "ThirdBox/Qwen3"` to a host that itself has a link named ThirdBox would be
  // relayed onward by the host — using the HOST's link token, on the host's authority.
  // Capability sets would compose transitively in ways nobody can audit; a peer sees a
  // host's LOCAL models only.
  //
  // Deliberately a typed error rather than `remote = undefined`. Clearing it would make the
  // qualified id merely unresolved, which falls through to local resolution — and that is
  // exactly the invariant-5 hazard the router's guard exists to prevent: the peer would be
  // silently answered by the HOST's local model, wrong weights and no error at all.
  if (remote && opts.origin === 'link') {
    return c.json(
      {
        error: {
          message:
            `'${requestedModel}' names a machine linked to this one. A linked machine serves ` +
            `only its own local models — link it directly instead.`,
          type: 'invalid_request_error',
          code: 'link_chaining_unsupported',
        },
      },
      400,
    )
  }

  // A request that asks for speech back (`modalities` with "audio") is never proxied, to any engine kind: llama.cpp's
  // /v1/chat/completions ignores `modalities` and answers 200 with text. It is answered by the spoken-reply runtime or
  // refused (audio-chat.ts). A request that does not ask takes every line below unchanged.
  if (audioRead && !('error' in audioRead) && parsedBody) {
    const audioAc = clientAbort(c)
    return handleAudioChatCompletion(c, d, {
      body: parsedBody, read: audioRead, route: routeResult, requestedModel, harness: chatHarness, codeSessionId: chatCodeSessionId, signal: audioAc.signal,
      accounting: {
        manager: serving.manager,
        gate: remote ? undefined : serving.gate,
        recordUsage: (completionTokens, durationMs) => recordOpenAiUsage(
          d, serving.manager, { usage: { prompt_tokens: 0, completion_tokens: completionTokens } }, 'openai', requestedModel || null, chatCodeSessionId, durationMs, chatHarness,
        ),
      },
    })
  }

  // Local: the caller's header set, minus `host`, the hop-by-hop headers, TurboLLM's own
  // credentials and a browser's Origin and Referer (all dropped just below). Remote: an ALLOWLIST
  // (invariant 7). Either way a chat body is re-sent as application/json (the isChat branch).
  // The peer's clients authenticate to THIS machine; their credential is meaningless on the
  // host and forwarding it would hand another box a secret it was never issued. The link
  // token replaces it, and is added nowhere else.
  // A link serves CHAT only. `requestedModel` is read from the body for
  // `/v1/chat/completions` AND `/v1/embeddings` (the latter needs its own `model` field to
  // route correctly among local pool slots — an unrelated fix); a qualified
  // `<machine>/<model>` id sent to `/v1/embeddings` therefore CAN resolve to a remote
  // target now, but is refused above (`link_embeddings_unsupported`) before ever reaching
  // here — so every remote request that reaches this line is a chat request. Every other
  // verb still routes with an empty id and can never reach the remote branch below at all.
  //
  // The query string is dropped for a remote request (M-5), for the same reason the header
  // set is an allowlist: a caller that passes a credential as a query parameter would
  // otherwise have it forwarded verbatim to another machine. Nothing on the façade's chat
  // route reads a query parameter.
  const remotePath = remote ? pathname : pathname + url.search
  // Local branch only — the remote branch derives the façade URL inside proxyStream, so there
  // is exactly one place that knows how a link URL is spelled.
  const upstream = target + remotePath
  const headers = remote ? linkHeaders(remote, c.req.raw.headers) : new Headers(c.req.raw.headers)
  // Hop-by-hop headers describe the client's connection to US, not ours to the engine, and undici refuses several
  // outright (`expect`, `transfer-encoding`, `keep-alive`, `upgrade`): fetch throws before any I/O and the client
  // gets a 500. curl adds `Expect: 100-continue` to any body over 1 MB (a base64 vision request), and every client
  // that streams its request body sends `Transfer-Encoding: chunked`.
  // So is any header the client's Connection value names (read before `connection` itself goes).
  if (!remote) for (const h of [...connectionNamed(headers), 'host', 'expect', ...HOP_BY_HOP]) headers.delete(h)
  // TurboLLM's own credentials (the Android WebView's app-secret cookie and header, and X-TurboLLM-Auth, which also
  // carries Turbo Link tokens) are for this daemon only — the engine never reads them, and whatever answers on the
  // engine's internal port must not see them. `authorization` and `x-api-key` are left alone even when they carry the
  // daemon key: an engine started with its own --api-key reads them.
  // Nor is a browser's Origin or Referer the engine's to judge: the engine is this daemon's loopback backend, and the
  // daemon is the caller's cross-origin boundary (/v1 CORS in server.ts, lanAuth). Forwarded, the Android LiteRT-LM
  // engine's own check (main.cc CrossSiteRefusal: a cross-origin POST must be application/json) refused a browser
  // app on another origin that posts its JSON as text/plain, and the daemon relayed the 403.
  if (!remote) for (const h of ['cookie', 'x-turbollm-auth', 'x-turbollm-app', 'origin', 'referer']) headers.delete(h)
  // The in-app SDK engine takes only its own bearer, never the client's key (engineRequestHeaders); others are unchanged.
  if (!remote) engineRequestHeaders(routeResult.engineKind ?? servingEngineKind(d), headers, undefined, target)

  const maxLimit = d.store.read().modelDefaults.maxTokens ?? 0
  // Cancel the upstream engine request if the client disconnects (same reason as
  // /v1/messages above) — abandoned OpenAI-protocol requests would otherwise keep
  // generating and occupy engine slots.
  const ac = clientAbort(c)
  const init: RequestInit & { duplex?: 'half' } = { method: c.req.method, headers, signal: ac.signal }
  /** Set when the gateway itself added `stream_options.include_usage` (below), not the caller. */
  let injectedUsage = false
  /** Request fields the LiteRT-LM server does not apply, for the response's X-Unapplied-Parameters (unappliedNote). */
  let unapplied: string | undefined

  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    if (isChat) {
      // Body already parsed above for routing. Apply token cap if set.
      if (parsedBody && maxLimit > 0) {
        parsedBody.max_tokens = clampMaxTokens(parsedBody.max_tokens as number | undefined, maxLimit)
      }
      // LiteRT-LM only reads `max_completion_tokens` (see applyEngineTokenLimit). The local engine's
      // kind says nothing about a Turbo Link host's engine, which shapes the request itself.
      // Both shaped for the engine the router actually sent this to: a pool slot's (see RouteResult), else the primary's.
      const localKind = routeResult.engineKind ?? servingEngineKind(d)
      if (parsedBody && !remote) applyEngineTokenLimit(localKind, parsedBody)
      // A Turbo Link peer chose tools and images by its own engine, not this one (G-5).
      if (parsedBody && opts.origin === 'link') {
        if (engineWithholdsVision(localKind) && carriesImage(parsedBody)) {
          return c.json({ error: { message: VISION_UNAVAILABLE, type: 'invalid_request_error', code: 'vision_unavailable' } }, 400)
        }
        if (engineWithholdsTools(localKind)) withholdTools(parsedBody)
      }
      // LiteRT-LM reads the OpenAI-standard top-level reasoning_effort itself, every OpenAI value being one it takes
      // (none/minimal/low/medium/high/xhigh): a client's own is kept as it is, not parsed through the shared aliases
      // ('none' → 'off', 'minimal' → 'low') and fitted to the model into chat_template_kwargs, which `serve` never reads, nor did the Android app's
      // server until it took chat_template_kwargs too. It was always deleted, so an opencode or SDK client's
      // reasoning_effort, its 'none' included, never reached a .litertlm.
      const litertLocal = !remote && localKind === 'litert-lm'
      // Rewrite the outbound model id for engines that serve under a fixed alias
      // (mlx-lm / vLLM) or that require the real loaded model path (mlx-vlm).
      // Routing above already used the caller's original id.
      // Turbo Link: the HOST aliases for its own engine behind its façade (it runs this very
      // function). What it needs is the unqualified key it advertised — the `<machine>/`
      // prefix names no machine there and would silently route to whatever it has loaded.
      if (parsedBody && remote) {
        parsedBody.model = remote.modelKey
      } else if (parsedBody) {
        const alias = engineModelAlias(localKind, routeResult.modelPath ?? d.manager.currentOpts()?.modelPath)
        if (alias) parsedBody.model = alias
      }
      // A plain OpenAI-protocol client (opencode/LiteLLM/any `@ai-sdk/openai-compatible`
      // caller — GitHub #213) sends the OpenAI-standard top-level `reasoning_effort` field,
      // not TurboLLM's own `chat_template_kwargs.reasoning_effort` shape. Recent llama.cpp
      // builds forward that field into chat_template_kwargs themselves, but relying on the
      // vendored engine's own version-dependent compat shim means an older build silently
      // drops the unrecognized top-level key — every variant then renders identically,
      // since the template's own `reasoning_effort|default('xhigh')` wins every time with no
      // visible error. Parsed here instead, through the same validated parser the
      // session-token override below uses, so it works regardless of engine version and a
      // bad/unsupported value (or the standard OpenAI 'high', fitted to the target model's own levels)
      // is handled once rather than left for the engine's `raise_exception` to hit. The raw
      // key is always deleted: forwarding it too would either duplicate what's below or, if
      // invalid, still reach a modern engine unsanitized. Not applied to `chat_template_kwargs`
      // yet — a Code-session override, if set, replaces it below — so the two sources are
      // resolved to a single effective value before either ever touches the outbound body.
      let effort: ReturnType<typeof parseReasoningEffort> 
      if (parsedBody && 'reasoning_effort' in parsedBody && !litertLocal) {
        // `parseReasoningEffort` already returns undefined for a non-string (e.g. a
        // LiteLLM-style explicit `null` for an unset optional), so the delete below must not
        // be gated on the value's type too — the key still has to go either way for "always
        // deleted" above to be true, or a non-string value skips this parser entirely and
        // reaches the engine exactly as raw as an unvalidated one would.
        effort = parseReasoningEffort(parsedBody.reasoning_effort)
        delete parsedBody.reasoning_effort
      }
      // A level in `chat_template_kwargs` (a linked peer sends it there, and so do TurboLLM-aware clients) goes
      // through the same fit as the top-level field, which wins when both are present. Removed here, written back
      // below from the one fitted value. LiteRT-LM keeps its own path. A model with no parsed levels (its template
      // sets its own default) has nothing to fit to: the client's kwargs level reaches it as sent, as before levels.
      const targetLevels = reasoningLevelsOfTarget(d, routeResult, requestedEntry)
      const clientKwargs = parsedBody?.chat_template_kwargs as Record<string, unknown> | undefined
      if (parsedBody && isJsonObject(clientKwargs) && 'reasoning_effort' in clientKwargs && !litertLocal && targetLevels) {
        effort ??= parseReasoningEffort(clientKwargs.reasoning_effort)
        const { reasoning_effort: _level, ...rest } = clientKwargs
        if (Object.keys(rest).length) parsedBody.chat_template_kwargs = rest
        else delete parsedBody.chat_template_kwargs
      }
      // Terminal-agent thinking-budget override (ADR-284) — OpenAI-protocol clients (pi/
      // opencode via this passthrough) reach the same `thinking_budget_tokens` field the
      // engine sampler reads directly (no Anthropic-shaped `thinking` object to translate,
      // unlike /v1/messages above). Same session-scoped-token gate as that handler.
      if (parsedBody && chatCodeSessionId) {
        const override = sessionAuth.getThinkingBudgetForToken(chatToken)
        if (override !== null) {
          if (override > 0) parsedBody.thinking_budget_tokens = override
          else if (override === 0) {
            // "Off", spelled the way every other "off" is (deleting the key spelled "unlimited").
            // Ahead of the effort block below, which keeps it (a level does not turn thinking back on).
            parsedBody.thinking_budget_tokens = 0
            parsedBody.chat_template_kwargs = { ...(parsedBody.chat_template_kwargs as Record<string, unknown> ?? {}), enable_thinking: false }
          } else delete parsedBody.thinking_budget_tokens
          // A budget set on the slider (anything but Off or Unlimited: Unlimited is stored as no override and never
          // gets here, so the client's off holds there) wins over what the client said about thinking, in either
          // spelling of its off (its own enable_thinking false, or a reasoning_effort 'off' or 'none', opencode's
          // no-reasoning variant, parsed above), as on /v1/messages, where it replaces a thinking {type:'disabled'}.
          // Left in, that off turned thinking off under the budget the user set, and kept the session's effort level
          // below from applying. The budget can be the web's default one, which a session's slider starts from, also
          // where the toolbar shows the effort select in place of the slider (a model with a reasoning-effort control).
          const clientKwargs = parsedBody.chat_template_kwargs as Record<string, unknown> | undefined
          if (override !== 0 && clientKwargs?.enable_thinking === false) {
            const kwargs = { ...clientKwargs }
            delete kwargs.enable_thinking
            if (Object.keys(kwargs).length) parsedBody.chat_template_kwargs = kwargs
            else delete parsedBody.chat_template_kwargs
          }
          if (override !== 0 && effort === 'off') effort = undefined
          // LiteRT-LM: the slider's budget or Off wins over the client's own top-level value the same way, so that is
          // dropped and the server gets what the budget fields say (litert-lm-request.ts: 0 → 'none', N → on).
          if (litertLocal) delete parsedBody.reasoning_effort
        }
        // Same override mechanism, for reasoning_effort — see session-auth.ts. A deliberate,
        // persistent Code-session override replaces whatever level the client itself sent on
        // this turn (including the plain-client value parsed above), same precedence the
        // thinking-budget override above already has. Not a client's 'off' ('none'): a level
        // says how hard to think, not whether, and the web used to set one for every terminal
        // session it opened (its default xhigh), so that off never got through from one; now it
        // sets only a level the user chose. The session's own 'off' still wins over a client's level.
        const effortOverride = sessionAuth.getReasoningEffortForToken(chatToken)
        if (litertLocal) {
          // The same precedence for LiteRT-LM, in the field it reads: the session's own 'off' wins; a level replaces the
          // client's level, but neither the client's off nor thinking turned off (the slider's Off, the client's own
          // enable_thinking false).
          const own = parsedBody.reasoning_effort
          const clientOff = typeof own === 'string' && /^(none|off)$/i.test(own)
          const thinkingOff = (parsedBody.chat_template_kwargs as Record<string, unknown> | undefined)?.enable_thinking === false
          if (effortOverride === 'off') parsedBody.reasoning_effort = 'none'
          else if (effortOverride !== null && !clientOff && !thinkingOff) parsedBody.reasoning_effort = effortOverride
        } else if (effortOverride !== null && (effortOverride === 'off' || effort !== 'off')) effort = effortOverride
      }
      // Applied exactly once, from whichever of the two sources above won, so a client value
      // and a session override that disagree (e.g. client sends 'medium' but the session's own
      // override is 'off') can never leave a stale `enable_thinking`/`reasoning_effort` key
      // behind from a discarded intermediate write — every prior key this pair can set is
      // cleared before the winning one is applied. 'off' collapses onto
      // enable_thinking/thinking_budget_tokens (reasoning-effort.ts) since it isn't itself a
      // template value.
      // A level (low/medium/xhigh) says how hard to think, not whether: thinking already off, by the slider's Off above
      // or the client's own enable_thinking false (which a slider's budget above clears), stays off and gets no
      // level. Its write used to clear that enable_thinking with the rest, and the web set an effort for every
      // terminal session it opened (its default xhigh, before it set only a level the user chose): the slider's Off kept only
      // thinking_budget_tokens 0, which vLLM, SGLang, MLX and llama.cpp builds without that sampler field ignore, so
      // the model went on thinking.
      const thinkingIsOff = (parsedBody?.chat_template_kwargs as Record<string, unknown> | undefined)?.enable_thinking === false
      // Fitted to the model this request reaches (a linked host's levels are the ones it advertised); the raw level is never stored.
      const fittedEffort = effort === undefined ? undefined : fitReasoningEffort(effort, targetLevels)
      // The prior keys are cleared whenever a level won, even when the fitted one is "omit" (the model's default).
      if (parsedBody && effort !== undefined && (effort === 'off' || !thinkingIsOff)) {
        const kwargs = { ...(parsedBody.chat_template_kwargs as Record<string, unknown> ?? {}) }
        delete kwargs.enable_thinking
        delete kwargs.reasoning_effort
        if (fittedEffort === 'off') {
          parsedBody.thinking_budget_tokens = 0
          kwargs.enable_thinking = false
        } else if (fittedEffort) {
          kwargs.reasoning_effort = fittedEffort
        }
        if (Object.keys(kwargs).length) parsedBody.chat_template_kwargs = kwargs
        else delete parsedBody.chat_template_kwargs
      }
      // Apply the scaffolding computed above. Standing rules go on the system message (stable
      // for the whole session → the engine's reusable prompt prefix is unaffected after turn
      // one); situational nudges go on the trailing user/tool turn, where they cost no prefix
      // reuse and where the model actually acts on them. Same division as the Anthropic path.
      if (parsedBody && chatGuidance && declaresTools(parsedBody)) {
        appendSystemRules(parsedBody, chatGuidance.system)
        appendNudges(parsedBody, chatGuidance.nudges)
        // The hard half of the loop breaker: at LOOP_ABORT_AFTER the model physically cannot
        // emit the same call again and has to answer in text, which ends the loop. `'none'` is
        // the OpenAI spelling of the Anthropic path's identical `oaiBody.tool_choice = 'none'`.
        if (chatGuidance.forceTextOnly) parsedBody.tool_choice = 'none'
      }
      // A streaming OpenAI response omits the final `usage` chunk unless the caller
      // opts in via `stream_options.include_usage` (standard OpenAI API behavior,
      // which llama.cpp's server mirrors) — without this, recordOpenAiStreamUsage
      // below silently sees no usage and GitHub #71 undercounts every streaming
      // OpenAI-protocol client that doesn't already request it. Only fills the gap
      // when the caller left it unset; never overrides an explicit choice.
      // The engine then ends the stream with a `choices: []` usage chunk the caller never asked
      // for, which breaks the standard `chunk.choices[0].delta` loop — so the client's copy has
      // it removed again below (withoutInjectedUsage); only the stats drain reads it.
      if (parsedBody?.stream === true && parsedBody.stream_options === undefined) {
        parsedBody.stream_options = { include_usage: true }
        injectedUsage = true
      }
      // The fields LiteRT-LM reads, from the finished body (shapeForEngine's LiteRT-LM half; the token cap ran above).
      if (parsedBody && litertLocal) shapeLitertLmRequest(parsedBody)
      // A forced tool call LiteRT-LM cannot make: refused as its Android server does (litertLmForcedToolChoiceError).
      const forced = parsedBody && litertLocal ? litertLmForcedToolChoiceError(parsedBody) : undefined
      if (forced) {
        return c.json({ error: { message: forced, type: 'invalid_request_error', param: 'tool_choice', code: 'unsupported_value' } }, 400)
      }
      if (parsedBody && litertLocal) unapplied = unappliedNote(litertLmUnappliedParameters(parsedBody), parsedBody.model)
      headers.delete('content-length') // re-serialised body has a new length
      headers.set('content-type', 'application/json') // re-serialised body; never inherited (a client's text/plain)
      init.body = parsedBody ? JSON.stringify(parsedBody) : ''
    } else if (isEmbeddings) {
      // Byte-for-byte passthrough of what was already buffered above to read `model` —
      // unlike chat, nothing here needs rewriting, so the original text is forwarded as-is
      // rather than re-serialized. The stale content-length header still has to go: undici
      // validates it against the body it's actually given and refuses a mismatch outright
      // (`fetch failed: invalid content-length header`), the same reason the isChat branch
      // above deletes it before setting its own re-serialized body.
      headers.delete('content-length')
      init.body = embeddingsBodyText ?? ''
    } else {
      init.body = c.req.raw.body
      init.duplex = 'half'
    }
  }

  // Unguarded before this fix: a throw here (e.g. the client disconnecting while the
  // body was being parsed/routed above hands fetch an ALREADY-aborted signal, which
  // throws immediately with no network I/O — clientAbort() fires ac.abort() synchronously
  // when c.req.raw.signal.aborted is already true) escaped straight to Hono's default
  // error handler: a bodyless 500 with no diagnostic, and no client-facing error envelope
  // at all. Mirrors the /v1/messages handler's guard above.
  // Same engine-slot limit the Anthropic handler enforces above, for OpenAI-protocol clients
  // (opencode / kilo / pi / scripts) — they reach the identical single engine, so leaving this
  // path ungated would just move the pile-up rather than remove it. Only chat completions: a
  // /tokenize or /embeddings call isn't a generation and must never queue behind one.
  let chatGateRelease: (() => void) | null = null
  // `!remote` (I-3): the gate is sized to the LOCAL engine's `--parallel` count, and a
  // federated generation touches no local engine. Gating it here throttles the other
  // machine's GPU behind this one's work — on a `--parallel 1` laptop, serially.
  if (isChat && serving.gate && !remote) {
    try {
      chatGateRelease = await serving.gate.acquire('bg', { signal: c.req.raw.signal, timeoutMs: opts.gateAcquireTimeoutMs ?? 600_000 })
    } catch (e) {
      const failure = openAiChatGateError(e)
      return c.json({ error: failure.error }, failure.status)
    }
  }

  // ── Developer request log (issue #211 follow-up) ───────────────────────────────────────
  // Same `isChat && !remote` gate as the usage-recording block below, for the identical
  // double-counting reason (I-1/I-4 above): a federated request is already captured once, on
  // the HOST's own gatewayV1Handler behind its façade. `parsedBody` is only non-null when
  // `isChat` — the guard order below matters so this never reads a null body.
  const rlCfg = requestLogConfig(d)
  const logId = isChat && !remote && parsedBody && d.requestLog && rlCfg.enabled
    ? d.requestLog.start({
        source: 'openai',
        harness: chatHarness,
        codeSessionId: chatCodeSessionId,
        modelKey: requestedModel || null,
        remote: null,
        stream: parsedBody.stream === true,
        params: extractParams(parsedBody),
        counts: summarizeRequest(parsedBody),
        ...(rlCfg.captureBodies ? { requestBody: JSON.stringify(parsedBody) } : {}),
      })
    : null
  let logFinalized = false
  /** Idempotent, same pattern as `/v1/messages`' own `finalizeLog` above — every early-return
   *  path from here on must go through this or the entry sits at `status: null` forever. */
  const finalizeLog = (result: RequestLogFinal): void => {
    if (!logId || logFinalized) return
    logFinalized = true
    d.requestLog!.finalize(logId, result)
  }

  // Counted as generating from BEFORE the fetch (review H1): llama-server sends no header until a non-stream reply is
  // generated whole (or, streaming, until prefill ends), so started once fetch() resolved, the engine read idle for
  // that whole window to keep-N eviction, its pool idle-TTL watchdog and hostIdleState, any of which could stop it
  // under this request. `!remote`: see the tap below (I-1, I-4). Ended exactly once, on whichever path finishes it.
  let localGenerating = isChat && !remote
  if (localGenerating) serving.manager.generationStart()
  const endLocalGeneration = (): void => {
    if (!localGenerating) return
    localGenerating = false
    serving.manager.generationEnd()
  }
  const requestStart = Date.now()
  let res: Response
  try {
    // proxyStream for the remote branch, not a bare fetch: it re-derives the façade URL from
    // the same helper the tests pin, and refuses to wake a host for a client that has already
    // gone away. `init.signal` is ac.signal, the client-abort chain (invariant 6).
    res = remote
      ? await proxyStream(remote, remotePath, init, ac.signal)
      : await fetch(upstream, init)
  } catch (e) {
    endLocalGeneration()
    chatGateRelease?.()
    const err = e as Error & { cause?: unknown }
    const isAbort = err.name === 'AbortError' || ac.signal.aborted
    const cause = err.cause instanceof Error ? `: ${err.cause.message}` : ''
    const code = isAbort ? 'client_disconnected' : 'engine_unreachable'
    const message = isAbort
      ? 'Client disconnected before the engine responded.'
      : `${err.message || 'Engine unreachable.'}${cause}`
    finalizeLog({ status: 500, error: { code, message }, durationMs: Date.now() - requestStart })
    return c.json({ error: { message, type: 'api_error', code } }, 500)
  }
  if (unapplied && res.ok) {
    const withNote = new Headers(res.headers)
    withNote.set('X-Unapplied-Parameters', unapplied)
    res = new Response(res.body, { status: res.status, statusText: res.statusText, headers: withNote })
  }

  // Best-effort session-stats recording (B4) for OpenAI chat completions, fully
  // fail-safe and non-intrusive: the client still gets the exact upstream stream/bytes
  // unchanged while we sniff usage off a copy fed only as fast as the client reads (`tapForClient`).
  // `!remote` (I-1, I-4): the HOST recorded this generation behind its façade — through
  // this very function — so recording it again here double-counts every federated
  // generation in `gateway_daily`, and `generationStart()` would light up this machine's
  // engine card (and its `hostIdleState`) for work its own engine is not doing.
  if (res.ok && res.body && isChat && !remote) {
    try {
      const { client: a, tap: b, clientClosed } = tapForClient(res.body, opts.clientIdleMs ?? CLIENT_IDLE_MS)
      // Still in flight (started before the fetch) while the tap drains, which publishes the live token count to
      // the engine card. (OpenAI clients don't get the prefill % — injecting return_progress would pollute their stream.)
      // The requester's own `stream` flag decides the drain shape: a non-streaming
      // OpenAI client (common for scripted/extension callers, `stream` false/absent)
      // gets ONE plain JSON body from the engine, not SSE `data:` lines — the SSE
      // parser would silently see no matches and record nothing (GitHub #71: this
      // gap would have made external-client tracking wrong for a common case).
      const drain = parsedBody?.stream === true
        ? recordOpenAiStreamUsage(d, serving.manager, b, 'openai', requestedModel || null, chatCodeSessionId, requestStart, chatHarness, logId, clientClosed)
        : recordOpenAiJsonUsage(d, serving.manager, b, 'openai', requestedModel || null, chatCodeSessionId, requestStart, chatHarness, logId)
      // Released when the tap finishes draining — i.e. when the engine has actually
      // stopped generating, NOT when this handler returns. Returning the streaming Response
      // hands bytes to the client while the engine is still busy, so releasing the slot here
      // would let the next queued request in on top of a still-running generation.
      logFinalized = true // the drain above owns finalizing this entry now, not the fallback below
      void drain.finally(() => { endLocalGeneration(); chatGateRelease?.() })
      if (injectedUsage) return withoutInjectedUsage(a, res)
      return new Response(a, { status: res.status, headers: relayedHeaders(res) })
    } catch (e) {
      finalizeLog({ status: res.status, error: { code: 'tee_error', message: (e as Error)?.message || 'Failed to tee the response body.' } })
      endLocalGeneration()
      chatGateRelease?.()
      return new Response(res.body, { status: res.status, headers: relayedHeaders(res) })
    }
  }

  // Non-chat passthrough, or a chat response with no body to drain (an engine error, or —
  // rarely — a 200 with an empty body) — nothing will ever call the drain's finally, so the
  // slot has to be given back right here.
  //
  // Deliberately does NOT call `describeEngineError(res)` to enrich this log entry: that reads
  // `res.text()`, which fully consumes `res.body` — and the code below still needs to hand that
  // SAME body to the client unread (the whole point of a pass-through). A status-only message
  // costs nothing to the stream; a detailed one would silently truncate every error response
  // this branch forwards. Same "never touch the client-facing stream" rule the success path
  // above follows via `tapForClient()` instead.
  finalizeLog(
    res.ok
      ? { status: res.status, durationMs: Date.now() - requestStart }
      : { status: res.status, error: { code: 'engine_error', message: `Engine returned HTTP ${res.status}.` }, durationMs: Date.now() - requestStart },
  )
  endLocalGeneration()
  chatGateRelease?.()
  // ── No host filesystem detail crosses the façade (final-review M-6) ───────────────────
  // llama.cpp's error JSON routinely embeds absolute model and binary paths, and this line
  // relayed the engine's body unchanged. Locally that is the user's own machine and the
  // detail is useful; behind the façade (`origin: 'link'`) it is another box's disk layout
  // crossing a machine boundary. The STATUS is preserved, so the peer still classifies the
  // failure — only the host's free text is withheld, exactly as `linkDownloadErr` and
  // `status-view.ts` already do for their surfaces.
  if (opts.origin === 'link' && !res.ok) {
    return c.json(
      {
        error: {
          message: "The host's engine could not complete the request.",
          type: 'api_error',
          code: 'engine_error',
        },
      },
      asClientStatus(res.status),
    )
  }
  // A Turbo Link chat stream lands here, not in the tap above: the injection happened on this machine.
  if (injectedUsage && res.ok && res.body) return withoutInjectedUsage(res.body, res)
  if (remote) {
    // fetch has already decoded whatever the host's side compressed (Cloudflare's edge gzips JSON for a client that
    // accepts it, and fetch always asks), but keeps the `content-encoding` header: relayed as-is, the client tries
    // to gunzip plain JSON and every non-streamed remote reply and error body is unreadable.
    const relayed = relayedHeaders(res)
    relayed.delete('content-encoding')
    relayed.delete('content-length')
    return new Response(res.body, { status: res.status, headers: relayed })
  }
  return new Response(res.body, { status: res.status, headers: relayedHeaders(res) })
}

/** Split an engine body into the stream the client gets and a copy for usage parsing, WITHOUT `tee()` (scalability review
 *  4.5). `tee()` reads the source as fast as its fastest branch: the parsing branch drained the engine whatever the
 *  client did, so a client that stalled without closing (stalled tunnel, paused reader) never fired an abort, the engine
 *  generated to max_tokens, the client's branch buffered the lot, and the gate slot stayed held to the end. Here the
 *  source is read only when the client pulls (highWaterMark 0), and the tap is fed from those same reads, so a stalled
 *  client stops the engine fetch via TCP backpressure and buffers nothing.
 *  A client that stays stalled past `idleMs` is cut off like one that left: the engine reader is cancelled (which ends
 *  the generation), the client's stream errors, and the tap CLOSES (not errors) so the parser still returns what it saw
 *  and the caller records that partial turn; `clientClosed()` tells it the end was the client's. A source error still
 *  errors both, so the parser's catch logs it as an engine fault. */
function tapForClient(body: ReadableStream<Uint8Array>, idleMs: number): { client: ReadableStream<Uint8Array>; tap: ReadableStream<Uint8Array>; clientClosed: () => boolean } {
  const reader = body.getReader()
  let tapCtl!: ReadableStreamDefaultController<Uint8Array>
  const tap = new ReadableStream<Uint8Array>({ start: (ctl) => { tapCtl = ctl } })
  let clientGone = false
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const stopWaiting = (): void => { clearTimeout(idleTimer); idleTimer = undefined }
  // The tap is closed at most once, whichever of end / cancel / idle comes first.
  const clientLeft = (reason: unknown): Promise<void> => {
    if (clientGone) return Promise.resolve()
    clientGone = true
    stopWaiting()
    tapCtl.close()
    return reader.cancel(reason)
  }
  let clientCtl!: ReadableStreamDefaultController<Uint8Array>
  const waitForClient = (): void => {
    idleTimer = setTimeout(() => {
      const idle = new Error(`Client stopped reading for ${Math.round(idleMs / 1000)}s.`)
      void clientLeft(idle).catch(() => {})
      clientCtl.error(idle)
    }, idleMs)
    idleTimer.unref() // a body nobody ever reads must not keep the process alive for the window
  }
  const client = new ReadableStream<Uint8Array>({
    start(ctl) { clientCtl = ctl; waitForClient() },
    async pull(ctl) {
      stopWaiting()
      try {
        const { done, value } = await reader.read()
        if (clientGone) return
        if (done) { tapCtl.close(); ctl.close(); return }
        tapCtl.enqueue(value) // drained eagerly by the parser: never accumulates
        ctl.enqueue(value)
        waitForClient()
      } catch (e) {
        if (clientGone) return
        tapCtl.error(e)
        ctl.error(e)
      }
    },
    cancel: (reason) => clientLeft(reason ?? new Error('Client closed the stream.')),
  }, { highWaterMark: 0 })
  return { client, tap, clientClosed: () => clientGone }
}

/** The client's copy of a streamed chat completion as it would have been without the `stream_options.include_usage`
 *  the gateway injected (see there): the `choices: []` usage chunk the engine sends only because of it is removed, and
 *  anything else that chunk carried goes back on the finish chunk before it. llama.cpp puts its final `timings` on the
 *  LAST chunk it sends (to_json_oaicompat_chat_stream), which is the usage chunk when one was asked for and the finish
 *  chunk otherwise; dropping the usage chunk whole took the timings with it. Every other line passes through unchanged
 *  as soon as it is complete; a finish chunk waits for the next line (the engine writes the two together), to see
 *  whether a usage chunk follows it. `content-length` is dropped since the body may now differ from the one it
 *  described, and `content-encoding` since fetch already decoded the body it applied to (see the remote relay above). */
function withoutInjectedUsage(body: ReadableStream<Uint8Array>, res: Response): Response {
  const parse = (line: string): Record<string, unknown> | undefined => {
    if (!line.startsWith('data:')) return undefined
    try {
      const chunk = JSON.parse(line.slice(5).trim()) as unknown
      return chunk !== null && typeof chunk === 'object' && !Array.isArray(chunk) ? chunk as Record<string, unknown> : undefined
    } catch { return undefined }
  }
  const usageOnly = (line: string): Record<string, unknown> | undefined => {
    const chunk = line.includes('"usage"') ? parse(line) : undefined
    return chunk && Array.isArray(chunk.choices) && chunk.choices.length === 0 && chunk.usage != null ? chunk : undefined
  }
  const finishChunk = (line: string): Record<string, unknown> | undefined => {
    const chunk = /"finish_reason"\s*:\s*"/.test(line) ? parse(line) : undefined
    return chunk && Array.isArray(chunk.choices) && chunk.choices.some((ch) => (ch as { finish_reason?: unknown } | null)?.finish_reason != null)
      ? chunk
      : undefined
  }
  const dec = new TextDecoder()
  const enc = new TextEncoder()
  let buf = ''
  let dropBlank = false // the blank line that terminated a dropped event goes with it
  let held: { chunk: Record<string, unknown>; raw: string } | undefined // a finish chunk (and its blank line), unsent
  const take = (line: string): string => {
    if (dropBlank && line.trim() === '') { dropBlank = false; return '' }
    dropBlank = false
    if (held) {
      if (line.trim() === '') { held.raw += line; return '' }
      const { chunk, raw } = held
      held = undefined
      const usage = usageOnly(line)
      if (!usage) return raw + take(line)
      dropBlank = true
      // Only what the request would not have produced comes off: `usage` itself. The fields both chunks carry (id,
      // model, created, ...) are the finish chunk's already.
      const extra = Object.keys(usage).filter((k) => k !== 'usage' && !(k in chunk))
      if (extra.length === 0) return raw
      for (const k of extra) chunk[k] = usage[k]
      const nl = raw.indexOf('\n')
      const head = nl === -1 ? raw : raw.slice(0, nl + 1)
      return `data: ${JSON.stringify(chunk)}${head.slice(head.trimEnd().length)}${raw.slice(head.length)}`
    }
    const finish = finishChunk(line)
    if (finish) { held = { chunk: finish, raw: line }; return '' }
    if (usageOnly(line)) { dropBlank = true; return '' }
    return line
  }
  const filtered = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(bytes, controller) {
      buf += dec.decode(bytes, { stream: true })
      let out = ''
      let nl: number
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl + 1)
        buf = buf.slice(nl + 1)
        out += take(line)
      }
      if (out) controller.enqueue(enc.encode(out))
    },
    flush(controller) {
      const rest = buf + dec.decode()
      let out = rest ? take(rest) : ''
      if (held) out += held.raw
      if (out) controller.enqueue(enc.encode(out))
    },
  }))
  const headers = relayedHeaders(res)
  headers.delete('content-length')
  headers.delete('content-encoding')
  return new Response(filtered, { status: res.status, headers })
}

// ── Coding-activity attribution for terminal-agent sessions ─────────────────

/** The only tool names that feed the Code launchpad's filesTouched/diff tiles. Claude Code sends
 *  them PascalCase (`Edit`/`Write`/`MultiEdit`, confirmed against a real transcript), so matching
 *  is case-insensitive; every other tool it has (Bash, Read, Grep, WebFetch, …) is deliberately
 *  ignored, exactly as on the in-process pi path, where only edit/write records carry a path. */
const CODE_ACTIVITY_TOOLS = new Set(['edit', 'write', 'multiedit'])

/** Reassembled tool calls off a NON-streaming OpenAI completion — the flat counterpart to
 *  streamToAnthropic's per-delta accumulation, for the same observer. An unparseable
 *  `arguments` string drops that one call rather than the whole turn's worth. */
function openAiToolCalls(oai: Record<string, unknown>): StreamToolCall[] {
  const raw = (oai.choices as Array<{ message?: { tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> } }> | undefined)
    ?.[0]?.message?.tool_calls
  if (!Array.isArray(raw)) return []
  const calls: StreamToolCall[] = []
  for (const tc of raw) {
    try {
      calls.push({ id: tc.id ?? '', name: tc.function?.name ?? '', input: JSON.parse(tc.function?.arguments ?? '') })
    } catch { /* skip this one call */ }
  }
  return calls
}

/** Above this combined `old_string.length + new_string.length`, an edit's unified diff is skipped
 *  and the record kept diff-less. `createPatch` is Myers (O(N × D)) and fully SYNCHRONOUS on
 *  Node's single thread, so a large enough edit stalls the WHOLE daemon for its duration — the
 *  UI, engine-card polling, other Code sessions, every other gateway turn. Measured against this
 *  repo's own `diff@9`: 22 KB of input → 22 ms, 69 KB → 168 ms, 140 KB → 653 ms, degrading
 *  superlinearly past that. A "rewrite this whole block" Edit of that size fits comfortably
 *  inside a 32k-token response budget (~4 chars/token), so it is reachable in ordinary use, not
 *  a crafted input. Skipping costs only the "Diff shipped" contribution — the file still gets
 *  its filesTouched credit, exactly as MultiEdit already does below. */
const MAX_DIFF_INPUT_CHARS = 64 * 1024

/** The file an edit/write tool call targets, across every harness's own spelling.
 *
 *  ── Why this is not just `file_path` (hostile-QA finding, 2026-08-18) ──────────────────────────
 *  `file_path` is CLAUDE CODE's spelling and nothing else's. Read off the installed binaries:
 *    claude    `file_path`   (PascalCase tools: Edit/Write/MultiEdit)
 *    pi 0.84   `path`        (`dist/core/tools/edit.js`, `write.js`: `Type.Object({ path: … })`)
 *    opencode  `filePath`    (its edit tool: `Struct({ filePath: String… })`)
 *  Because this read `file_path` only, EVERY pi and opencode call fell through the `if (!path)
 *  continue` guard: nothing was ever added to `pendingCodeToolCalls`, so the tool-call timeline and
 *  the launchpad's filesTouched / "Diff shipped" tiles stayed empty for both harnesses while the run
 *  was still optimistically marked done. The whole point of porting attribution to the OpenAI path
 *  was those tiles, so the feature was dead on arrival for the two harnesses it was built for.
 *
 *  Order is claude-first only because it is the highest-traffic client; the spellings are disjoint,
 *  so precedence never actually decides anything. */
function editedPath(input: Record<string, unknown>): string {
  for (const key of ['file_path', 'filePath', 'path']) {
    const v = input[key]
    if (typeof v === 'string' && v) return v
  }
  return ''
}

/** The before/after text of a single-file edit, across each harness's spelling.
 *
 *  claude   `old_string` / `new_string`
 *  opencode `oldString`  / `newString`
 *  pi       an `edits: [{ oldText, newText }]` ARRAY — several replacements in one call, which is
 *           structurally MultiEdit rather than Edit. Exactly one element can be rendered as a
 *           unified diff honestly; for several, the fragments' line positions relative to each other
 *           are unknown, so this returns empty and the caller records the edit WITHOUT a diff. That
 *           mirrors the existing MultiEdit branch below: the file still gets filesTouched credit, and
 *           an omitted number beats a fabricated one nobody can tell is wrong. */
function editStrings(input: Record<string, unknown>): { oldString: string; newString: string } {
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const edits = input.edits
  if (Array.isArray(edits)) {
    if (edits.length !== 1) return { oldString: '', newString: '' }
    const e = (edits[0] ?? {}) as Record<string, unknown>
    return { oldString: str(e.oldText ?? e.old_string ?? e.oldString), newString: str(e.newText ?? e.new_string ?? e.newString) }
  }
  return {
    oldString: str(input.old_string ?? input.oldString),
    newString: str(input.new_string ?? input.newString),
  }
}

/** Test-only re-exports. These two functions decide whether ANY work is attributed for a harness,
 *  and reading the wrong field name silently zeroes the whole feature — so they are tested directly
 *  rather than only through a full streaming request. */
export const editedPathForTest = editedPath
export const editStringsForTest = editStrings

/** Edit/Write/MultiEdit calls a session's CLI has been TOLD to make but is not yet known to have
 *  actually made, keyed `codeSessionId -> tool_use id -> record`.
 *
 *  Why they can't be credited on sight: the gateway sees a call the instant the ENGINE emits it —
 *  before the CLI has run it, and before the user has been asked to permit it. Crediting there
 *  counts files that were never modified and diffs that were declined or that failed outright
 *  (an `Edit` whose `old_string` isn't found or isn't unique is the single most common local-model
 *  tool failure, and the model then RETRIES, so the same logical change lands 2-4 times). Those
 *  are precisely the two tiles this feature exists to populate, so an approximation there is worse
 *  than nothing. The in-process pi path has never had this problem — it only records a
 *  ToolCallRecord on a `tool_call` event whose status is already 'done'/'error'
 *  (code-run-manager.ts) — and this path is deliberately built to match it.
 *
 *  The outcome IS observable, just one turn later: an Anthropic-protocol client resends the whole
 *  conversation every request, so the request AFTER a tool_use carries that call's `tool_result`
 *  block (with `is_error` when it failed or was declined). commitConfirmedCodeToolCalls below
 *  reads it and commits only what really happened.
 *
 *  Pure in-memory and deliberately so, mirroring session-auth.ts: this is ephemeral state tied to
 *  a live CLI subprocess whose worst-case loss is one turn of tile credit, and a daemon restart
 *  has already killed the PTY that produced it. */
const pendingCodeToolCalls = new Map<string, Map<string, ToolCallRecord>>()

/** Ceiling on one session's un-confirmed records. In normal operation a turn's calls are all
 *  resolved by the very next request, so this map holds a handful of entries at a time; the cap
 *  only matters for calls whose result never arrives at all (the CLI is killed mid-turn, the
 *  user abandons a permission prompt), which would otherwise sit here until the daemon restarts.
 *  Oldest-first eviction, which is also age order — a record still unconfirmed after hundreds of
 *  later calls is never going to be. */
const MAX_PENDING_PER_SESSION = 256

/** A session's CLI is gone (token revoked), so no later request can confirm what it left pending. */
function forgetPendingCodeToolCalls(codeSessionId: string): void {
  pendingCodeToolCalls.delete(codeSessionId)
}
sessionAuth.onRevoke(forgetPendingCodeToolCalls)

/** How many Code sessions currently hold pending calls — for tests asserting the map does not grow
 *  with the number of sessions the daemon has ever seen. */
export function pendingCodeToolCallSessionCount(): number {
  return pendingCodeToolCalls.size
}

/** Observe a turn a Code session's terminal-launched CLI just took: stash its file-touching tool
 *  calls as PENDING (see pendingCodeToolCalls — they are committed only once a later request
 *  confirms the CLI really applied them) and mark the run shipped.
 *
 *  Why this lives in the gateway at all: a terminal session's CLI executes its own edits inside
 *  its own subprocess and never reports them back, so nothing downstream of it can see them. The
 *  gateway is the one component that does — it is the HTTP intermediary the CLI asks for every
 *  token — and it already knows which session a request belongs to from the session-scoped bearer
 *  token (resolveCodeSession). Without this, a terminal session moved none of the "Coding
 *  activity" tiles no matter how much real work it did.
 *
 *  Two paths were considered and rejected before this one: the CLI's process-exit event (leaving
 *  the terminal tab is Ctrl+D, which does NOT quit the CLI — see TerminalView.tsx and ADR-298 —
 *  so it almost never fires in real use), and parsing Claude Code's own private on-disk JSONL
 *  transcript (undocumented, third-party, single-agent-only, and outside our data directory).
 *
 *  Wholly best-effort: any failure here is swallowed, because this is a side observation of a
 *  request whose actual job is to answer the CLI. */
function observeCodeSessionTurn(d: Deps, codeSessionId: string, calls: StreamToolCall[]): void {
  try {
    const run = d.db.getAgentRun(codeSessionId)
    if (!run) return

    // A request still streaming when its session's token was revoked ends after forgetPendingCodeToolCalls ran: its
    // calls can never be confirmed, and recording them would re-create the entry that revoke just released.
    if (!sessionAuth.hasToken(codeSessionId)) return
    let pending = pendingCodeToolCalls.get(codeSessionId)
    for (const call of calls) {
      const name = call.name.toLowerCase()
      if (!CODE_ACTIVITY_TOOLS.has(name)) continue
      // Without an id there is no `tool_result` to ever match this against, so it could only be
      // credited unconditionally — the exact thing the pending/confirm split exists to prevent.
      // A real client always sends one; the protocol needs it to address the result back.
      if (!call.id) continue
      // `input` came off the wire as JSON — narrow every field rather than trusting the shape.
      const input = (call.input ?? {}) as Record<string, unknown>
      const path = editedPath(input)
      if (!path) continue
      let record: ToolCallRecord
      if (name === 'write') {
        // No diff: codeStats() counts diff lines for 'edit' only, and a whole-file write has no
        // meaningful before-state here anyway. It still lands in filesTouched, which is the
        // entirety of what a write contributes on the pi path too.
        record = { id: call.id, name: 'write', args: { path } }
      } else if (name === 'edit') {
        const { oldString, newString } = editStrings(input)
        record = oldString.length + newString.length > MAX_DIFF_INPUT_CHARS
          ? { id: call.id, name: 'edit', args: { path } } // see MAX_DIFF_INPUT_CHARS
          : { id: call.id, name: 'edit', args: { path }, diff: createPatch(path, oldString, newString) }
      } else {
        // MultiEdit carries N independent {old_string,new_string} FRAGMENT pairs and no file
        // content, so there is no honest way to reconstruct one unified diff from it — the
        // fragments' line positions relative to each other are unknown. Recorded as an edit for
        // filesTouched credit with the diff deliberately omitted: an omitted number is a gap in
        // "Diff shipped", a fabricated one is a wrong number nobody can tell is wrong.
        record = { id: call.id, name: 'edit', args: { path } }
      }
      if (!pending) {
        pending = new Map<string, ToolCallRecord>()
        pendingCodeToolCalls.set(codeSessionId, pending)
      }
      pending.set(call.id, record)
    }
    while (pending && pending.size > MAX_PENDING_PER_SESSION) {
      const oldest = pending.keys().next().value
      if (oldest === undefined) break
      pending.delete(oldest)
    }

    // Optimistic, and deliberately so: observing ANY real turn on this session — even a
    // text-only reply or a pure Bash/Read turn — is what marks it shipped. The alternative is
    // waiting for a completion signal that in practice never arrives, because leaving the
    // terminal tab does not quit the CLI (ADR-298), so the overwhelming majority of real
    // sessions would stay 'queued' forever and never count toward "Tasks shipped". A run that
    // is genuinely still going simply gets marked again on its next turn. Unlike the tool-call
    // records above this needs no confirmation: the claim it makes is "this session did real
    // work", which the turn itself already proves regardless of how any one call turned out.
    //
    // It also removes a second, quieter wrong: CodeRunManager.reconcileOnStartup force-marks
    // every code run still 'queued'/'running' at daemon startup as 'interrupted'. A terminal
    // session that never left 'queued' was being labelled interrupted on the next restart no
    // matter how much work it had actually done.
    d.db.updateAgentRun(run.id, { status: 'done', endedAt: new Date().toISOString() })
  } catch { /* swallow — attribution is best-effort and must never affect the CLI's response */ }
}

/** Commit the pending records this INCOMING request proves the CLI actually applied, into the
 *  same table the in-process pi agent writes (`messages.tool_calls`) — so codeStats() still needs
 *  no knowledge that a second kind of agent exists.
 *
 *  An Anthropic-protocol client resends the entire conversation every turn, so a `tool_use` the
 *  gateway stashed on turn N reappears here as a `tool_result` block carrying its verdict. A
 *  result with `is_error: true` — the tool threw, its preconditions failed, or the user declined
 *  it at a permission prompt — retires the pending record WITHOUT crediting it; anything else
 *  commits it. Either way it leaves the pending map, so the same call can never be counted twice
 *  no matter how many later requests replay the same history.
 *
 *  Runs on every request for a resolved Code session, ahead of anything that touches the engine,
 *  and returns immediately when the session has nothing pending (the overwhelmingly common case
 *  — no scan of a large conversation happens for a client that isn't mid-edit). Best-effort like
 *  the rest of this feature: it must never affect the CLI's own response. */
function commitConfirmedCodeToolCalls(d: Deps, codeSessionId: string, req: AnthropicRequest): void {
  try {
    const pending = pendingCodeToolCalls.get(codeSessionId)
    if (!pending || pending.size === 0) return

    const confirmed: ToolCallRecord[] = []
    for (const msg of req.messages ?? []) {
      const raw = msg.content
      // Array.isArray rather than anthropic.ts's `typeof raw === 'string'` test: this runs before
      // the request has been validated at all, and one malformed message must cost at most its own
      // blocks, not throw out of the loop and strand the whole session's pending set.
      if (!Array.isArray(raw)) continue
      for (const block of raw) {
        if (block.type !== 'tool_result') continue
        const record = pending.get(block.tool_use_id)
        if (!record) continue
        pending.delete(block.tool_use_id)
        if (block.is_error !== true) confirmed.push(record)
      }
    }
    if (pending.size === 0) pendingCodeToolCalls.delete(codeSessionId)
    if (confirmed.length === 0) return

    // Looked up only now, not on entry: a request that confirms nothing must cost this session
    // no DB work at all, and a run row that has since disappeared simply drops the credit.
    const run = d.db.getAgentRun(codeSessionId)
    if (!run) return
    d.db.addMessage(run.convId, 'assistant', '', { toolCalls: confirmed })
  } catch { /* swallow — attribution is best-effort and must never affect the CLI's response */ }
}

// ── session-stats recording helpers (B4) ────────────────────────────────────
// `engine` in each: the Manager that ran the generation (servingEngine), whose engine card and session stats it is.

/** Record usage from a non-streaming OpenAI completion. Fail-safe. Also persists a durable
 *  `api_usage` row (GitHub #71) — `source`/`modelKey` distinguish gateway (external-client)
 *  traffic from in-app chat, which records into `messages` instead. `codeSessionId`/`durationMs`
 *  (ADR-284) attribute this row to a terminal-agent session for TerminalToolbar.tsx's stats. */
function recordOpenAiUsage(d: Deps, engine: Manager, oai: Record<string, unknown>, source: 'anthropic' | 'openai', modelKey: string | null, codeSessionId: string | null = null, durationMs: number | null = null, harness: string | null = null): void {
  try {
    const usage = oai.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined
    const timings = oai.timings as { prompt_per_second?: number; predicted_per_second?: number } | undefined
    engine.recordCompletion({
      inputTokens: usage?.prompt_tokens,
      outputTokens: usage?.completion_tokens,
      promptTps: timings?.prompt_per_second,
      genTps: timings?.predicted_per_second,
    })
    d.db.recordApiUsage({
      source, modelKey, promptTokens: usage?.prompt_tokens ?? 0, genTokens: usage?.completion_tokens ?? 0,
      codeSessionId, durationMs, harness,
      // Already extracted for the engine card two lines up; persisting them is what lets the
      // stats row report the engine's real rates instead of deriving both from `durationMs`.
      promptTps: timings?.prompt_per_second, genTps: timings?.predicted_per_second,
    })
  } catch { /* swallow — stats are best-effort */ }
}

/** Drain the tap copy of a NON-streaming OpenAI JSON body (a single response, not SSE) to
 *  record usage — the `/v1/*` pass-through's counterpart to `recordOpenAiStreamUsage` for
 *  requests where the caller didn't set `stream: true`. Never touches the client-facing
 *  stream; all errors are swallowed. `startedAt` (Date.now() at the ORIGINAL fetch call) —
 *  duration is computed here, at true completion, not at the call site (which fires before
 *  this drain even starts). */
async function recordOpenAiJsonUsage(d: Deps, engine: Manager, body: ReadableStream<Uint8Array>, source: 'anthropic' | 'openai', modelKey: string | null, codeSessionId: string | null = null, startedAt: number | null = null, harness: string | null = null, logId: string | null = null): Promise<void> {
  try {
    const text = await new Response(body).text()
    const oai = JSON.parse(text) as Record<string, unknown>
    recordOpenAiUsage(d, engine, oai, source, modelKey, codeSessionId, startedAt != null ? Date.now() - startedAt : null, harness)
    // Observe half of coding-activity attribution for OPENAI-protocol harnesses — the counterpart
    // to the Anthropic handler's own observeCodeSessionTurn call. Reuses `openAiToolCalls`, which
    // already existed for that path's OpenAI-shaped responses; nothing is forked.
    if (codeSessionId) {
      try { observeCodeSessionTurn(d, codeSessionId, openAiToolCalls(oai)) } catch { /* swallow */ }
    }
    // Developer request log (issue #211 follow-up) — same drained copy, no second parse.
    if (logId && d.requestLog) {
      const usage = oai.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined
      const timings = oai.timings as { prompt_per_second?: number; predicted_per_second?: number } | undefined
      d.requestLog.finalize(logId, {
        status: 200,
        promptTokens: usage?.prompt_tokens, completionTokens: usage?.completion_tokens,
        promptTps: timings?.prompt_per_second, genTps: timings?.predicted_per_second,
        durationMs: startedAt != null ? Date.now() - startedAt : null,
        finishReason: (oai.choices as Array<{ finish_reason?: string }> | undefined)?.[0]?.finish_reason ?? null,
        responseBody: requestLogConfig(d).captureBodies ? text : undefined,
      })
    }
  } catch { /* swallow — stats are best-effort */ }
}

/** Reassemble tool calls from an OpenAI SSE stream's `choices[0].delta.tool_calls[]` fragments.
 *
 *  OpenAI streams a tool call in pieces: the first delta for a given `index` carries `id` and
 *  `function.name`, and every later delta for that same index appends a slice of
 *  `function.arguments` — so a single call's JSON arrives split across many chunks and must be
 *  concatenated before it can be parsed. Keyed by `index` (not `id`, which only appears once).
 *
 *  Mirrors streamToAnthropic's per-delta accumulation, which does the same job for the Anthropic
 *  path; kept separate because this one never has to emit Anthropic SSE events, only collect. */
class StreamingToolCallAccumulator {
  private byIndex = new Map<number, { id: string; name: string; args: string }>()

  observe(chunk: Record<string, unknown>): void {
    const deltas = (chunk.choices as Array<{ delta?: { tool_calls?: Array<Record<string, unknown>> } }> | undefined)
      ?.[0]?.delta?.tool_calls
    if (!Array.isArray(deltas)) return
    for (const delta of deltas) {
      const index = typeof delta.index === 'number' ? delta.index : 0
      const entry = this.byIndex.get(index) ?? { id: '', name: '', args: '' }
      if (typeof delta.id === 'string' && delta.id) entry.id = delta.id
      const fn = (delta.function ?? {}) as { name?: unknown; arguments?: unknown }
      if (typeof fn.name === 'string' && fn.name) entry.name = fn.name
      if (typeof fn.arguments === 'string') entry.args += fn.arguments
      this.byIndex.set(index, entry)
    }
  }

  /** The completed calls, in stream order. A call whose accumulated `arguments` never became valid
   *  JSON is dropped — one bad call, not the whole turn (same rule as `openAiToolCalls`). */
  calls(): StreamToolCall[] {
    const out: StreamToolCall[] = []
    for (const [, entry] of [...this.byIndex.entries()].sort((a, b) => a[0] - b[0])) {
      if (!entry.name) continue
      try { out.push({ id: entry.id, name: entry.name, input: JSON.parse(entry.args) }) } catch { /* skip */ }
    }
    return out
  }
}

/** Drain the tap copy of a streaming OpenAI SSE body to record final usage (B4) plus a
 *  durable `api_usage` row (GitHub #71). Never touches the client-facing stream; all
 *  errors are swallowed. `startedAt` — see recordOpenAiJsonUsage's doc comment; same reason. */
async function recordOpenAiStreamUsage(d: Deps, engine: Manager, body: ReadableStream<Uint8Array>, source: 'anthropic' | 'openai', modelKey: string | null, codeSessionId: string | null = null, startedAt: number | null = null, harness: string | null = null, logId: string | null = null, clientClosed: () => boolean = () => false): Promise<void> {
  // Developer request log (issue #211 follow-up): `captureBody` gates only whether the
  // generated text is reassembled; TTFT/finish-reason are cheap enough to always track once
  // `logId` exists.
  const captureBody = logId ? requestLogConfig(d).captureBodies : false
  let liveOut = 0 // running generated-token count for the live engine-card row
  // Only allocated for a resolved Code session — a plain script's stream pays nothing.
  const toolCalls = codeSessionId ? new StreamingToolCallAccumulator() : null
  try {
    // The chunk-scan itself is shared with chat-upstream.ts's identical need (issue #211) —
    // see `drainOpenAiSseForLog`'s own doc comment. `onChunk` carries everything that's
    // specific to THIS call site: the live engine-card counter and terminal-agent tool-call
    // accumulation, neither of which chat-upstream's capture needs.
    const result = await drainOpenAiSseForLog(body, {
      captureBody,
      startedAt: startedAt ?? undefined,
      onChunk: (chunk) => {
        const delta = (chunk.choices as Array<{ delta?: { content?: string; reasoning_content?: string } }> | undefined)?.[0]?.delta
        if (delta && (delta.content || delta.reasoning_content)) {
          try { engine.setLiveGen({ phase: 'gen', pct: 0, outputTokens: ++liveOut }) } catch { /* best-effort */ }
        }
        toolCalls?.observe(chunk)
      },
    })
    const { promptTokens, promptTps, genTps, ttftMs, finishReason, responseText } = result
    // A client that left early never saw the engine's final usage chunk: the content deltas counted so far stand in
    // for the generated tokens (the prompt count is whatever the stream had reported, 0 when nothing yet).
    const closedEarly = clientClosed()
    const completionTokens = closedEarly && result.completionTokens === 0 ? liveOut : result.completionTokens
    if (codeSessionId && toolCalls) {
      try { observeCodeSessionTurn(d, codeSessionId, toolCalls.calls()) } catch { /* swallow */ }
    }
    engine.recordCompletion({ inputTokens: promptTokens, outputTokens: completionTokens, promptTps: promptTps ?? 0, genTps: genTps ?? 0 })
    d.db.recordApiUsage({
      source, modelKey, promptTokens, genTokens: completionTokens,
      codeSessionId, durationMs: startedAt != null ? Date.now() - startedAt : null, harness,
      // Accumulated from the stream's own `timings` above (null when the engine reported none —
      // recordApiUsage stores that as null, and the reader falls back to the old derivation).
      promptTps: promptTps ?? undefined, genTps: genTps ?? undefined,
    })
    if (logId && d.requestLog) {
      d.requestLog.finalize(logId, {
        // An interrupted turn (Esc in a client, an idle cut-off) is the client's doing, not an engine fault.
        status: closedEarly ? null : 200,
        error: closedEarly ? { code: 'client_closed', message: 'The client closed the stream before the response finished.' } : undefined,
        promptTokens, completionTokens, promptTps, genTps, ttftMs, finishReason,
        durationMs: startedAt != null ? Date.now() - startedAt : null,
        responseBody: captureBody ? JSON.stringify({ content: responseText }) : undefined,
      })
    }
  } catch (e) {
    // The read loop itself failed (not "stats are best-effort" swallow-worthy from the log
    // entry's point of view) — still finalize so the UI shows this request completed with an
    // error, rather than sitting at "pending" forever.
    if (logId && d.requestLog) {
      d.requestLog.finalize(logId, {
        status: null, error: { code: 'stream_read_error', message: (e as Error)?.message || 'Failed to read the engine stream.' },
        durationMs: startedAt != null ? Date.now() - startedAt : null,
      })
    }
  }
}
