import type { Hono } from 'hono'
import { mediaRowRefusal } from '../services/media-row-access'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import type { Deps } from '../deps'
import type { ApiKey, DeepReadonly } from '../config/config'
// A VALUE import, not a type one: `ValueError.field` is the only part of a failed
// `validate()` that may cross the façade (see the `invalid_config` branch below).
import { ValueError } from '../config/config'
import { linkAuth, requireCapability } from './link-auth'
import { gatewayBodyLimit, gatewayV1Handler } from '../gateway/gateway'
import { isJsonObject, NOT_A_JSON_OBJECT } from '../gateway/jev-serving'
import { buildModelStatus } from '../services/status-view'
import { startEngine, stopEngine } from '../services/engine-lifecycle'
import type { Incompatibility } from '../engines/compat'
import { unlistedForLoading } from '../engines/registry'
import type { ModelEntry } from '../models/scanner'
import {
  enqueueDownload,
  listDownloads,
  removeDownload,
  type DownloadFailure,
} from '../services/download-lifecycle'
// The single-file model formats a repo-file download may produce — the SAME set the
// download manager's own enqueue guards enforce, imported rather than restated so the
// façade can never accept (or reject) a format the local route treats differently.
import { SINGLE_FILE_MODEL_RE } from '../downloads/downloads'
import { allowsModel, hasCapability } from './capabilities'
import { applyScopedPatch, scrubConfigForRead } from './config-scope'
import { canWake, hostIdleState } from './host-idle'
import { LINK_NO_LOAD_HEADER } from './link-proxy'
import { FALLBACK_MACHINE_NAME, sanitizeMachineName } from './machine-name'
import { LINK_API_VERSIONS } from './protocol'
import { LINK_CAPABILITIES, redactDownload, type HelloResponse } from './types'
import { emit } from '../telemetry/runtime/typed-emit'
import { inferenceServed } from '../telemetry/events/link'

// linkAuth (link-auth.ts) puts the resolved key on the context as `linkKey`, but the
// plain `Hono` type in this function's signature carries no Variables — so route
// handlers below see it through this narrowed local alias rather than widening the
// exported signature (which task 6's interface pins to `Hono`).
type LinkEnv = { Variables: { linkKey: DeepReadonly<ApiKey> } }

/** Stable identity for THIS install, minted once and persisted. The peer keeps it so it
 *  can tell "the tunnel URL changed but it's the same box" (normal, every Kaggle session)
 *  from "this URL now points at a DIFFERENT box" (needs a warning, not a silent adopt). */
export function machineId(d: Deps): string {
  const daemon = d.store.snapshot().daemon as { machineId?: string }
  if (daemon.machineId) return daemon.machineId
  const id = randomUUID()
  d.store.update((cfg) => {
    ;(cfg.daemon as unknown as { machineId?: string }).machineId ??= id
  })
  return id
}

/** What this box calls itself to a peer.
 *
 *  `daemon.machineName` is the user's own choice (Settings → Turbo Link). When it is unset
 *  — which it is on every existing install, since nothing wrote the field before this —
 *  fall back to the OS HOSTNAME rather than the literal string "TurboLLM": every host
 *  answering with an identical constant makes the peer's "Linked machines" list, and
 *  `describeStatus`'s deliberately machine-naming copy, useless the moment there are two
 *  links. `os.hostname()` is cross-platform and needs no configuration; the constant
 *  survives only as a last resort for the (theoretical) empty-hostname case. */
export function resolveMachineName(configured: string | undefined): string {
  // Sanitised at the source, not just on adoption. A peer that trusts this field turns it
  // into the machine segment of every qualified `<machine>/<model>` id, and `/` there
  // sends the id into the peer's LOCAL substring resolution (machine-name.ts). A hostname
  // cannot contain `/`, but `daemon.machineName` is a free-text field — and a peer running
  // an older build has no sanitiser of its own, so the honest fix is to never emit one.
  const chosen = configured?.trim()
  if (chosen) return sanitizeMachineName(chosen)
  try {
    return sanitizeMachineName(hostname())
  } catch {
    return FALLBACK_MACHINE_NAME
  }
}

/** Single-attribution reporting for a federated generation (spec §5.6).
 *
 *  THIS machine is the host — it ran the tokens, so it is the one that counts them. The
 *  peer that took the click and proxied the request here reports nothing for the same
 *  generation (see the remote branch in gateway/gateway.ts): counting on both ends would
 *  double every federated generation and corrupt every funnel derived from it.
 *
 *  Three properties, all deliberate:
 *   - **Absent telemetry is a no-op.** `d.telemetry` is optional (absent in tests, and
 *     whenever the emitter failed to construct) — same convention as link-admin-routes.ts.
 *   - **A throw can never reach the caller.** This runs on the generation path; attribution
 *     must never be the reason a prompt fails. `Emitter.emit` swallows its own errors
 *     today, so the catch is belt-and-braces against a future one that doesn't.
 *   - **Only a REAL generation is counted.** Callers invoke this only after the shared
 *     gateway handler answered; a capability refusal or a typed wake-gate 503 returns
 *     earlier and is never reported, because the host ran nothing.
 *
 *  `cancelled` (core/enums.ts's `OUTCOMES`) is deliberately never emitted here: a client
 *  that vanishes mid-stream is not observable at this point without instrumenting the SSE
 *  relay itself, and a guessed value is worse than an absent one. */
function reportServed(d: Deps, outcome: 'ok' | 'fail', streamed: boolean): void {
  if (!d.telemetry) return
  try {
    emit(d.telemetry, inferenceServed, { via: 'link', outcome, streamed })
  } catch { /* never break a generation over a telemetry write */ }
}

/** A Hugging Face repo id: exactly `owner/name`, both segments drawn from the character
 *  set HF actually permits. Anchored and single-slash on purpose — `a/b/c`, `../../etc`
 *  and a bare name are all malformed, and each of them would otherwise reach code that
 *  builds a destination directory out of the string. */
const HF_REPO_ID = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/

/** A single-file model WITHIN that repo — a `.gguf` or a `.litertlm` bundle, with no
 *  traversal and no absolute-path shape. The two are the formats a standalone repo-file
 *  download can produce a loadable model from (safetensors need their whole directory,
 *  which the host's own UI enqueues file-by-file; the peer contract stays single-file).
 *  The extension set itself is the download manager's SINGLE_FILE_MODEL_RE — one
 *  definition across the local and façade transports. Forward slashes are allowed
 *  (HF repos have subfolders, and the web picker sends a full repo path when two
 *  bundles share a basename across them) — `\` is not, since it is a
 *  separator on the host even though it is a legal filename character on HF. */
function isSafeRepoFile(rfilename: string): boolean {
  if (!rfilename || rfilename.length > 512) return false
  if (!SINGLE_FILE_MODEL_RE.test(rfilename)) return false
  if (rfilename.includes('\\') || rfilename.startsWith('/')) return false
  if (/^[A-Za-z]:/.test(rfilename)) return false
  return rfilename.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

/** Serialize a `DownloadFailure` for a PEER.
 *
 *  The one difference from the local route's rendering, and the reason this exists: a
 *  `hostDetail` message is a raw `Error.message` from the host's filesystem or network
 *  stack, which routinely carries an absolute path. The local UI shows it (same machine);
 *  a peer gets the code and a fixed string. The failure is still visible and still typed —
 *  only the host's free text is withheld. */
function linkDownloadErr(c: { json: (b: unknown, s: number) => Response }, f: DownloadFailure): Response {
  return c.json(
    {
      error: {
        code: f.code,
        message: f.hostDetail ? 'The host could not start that download.' : f.message,
      },
    },
    f.status,
  )
}

/** The request body when it is a JSON object, else `{}`, so a body that is not JSON at all,
 *  or JSON that is not an object, falls into the route's own 400 for a missing field. A body
 *  of `null` threw at the first field read instead: a bare 500 from Hono's default handler. */
async function objectBody(
  c: { req: { json: () => Promise<unknown> } },
): Promise<Record<string, unknown>> {
  const parsed = await c.req.json().catch(() => ({}))
  return isJsonObject(parsed) ? parsed : {}
}

/** A predicate giving why the host hides a model from a peer, or null when the peer sees it: the host's own rule for
 *  what is listed for loading (registry.ts unlistedForLoading, web model-kind.ts listedForLoading), applied here
 *  because a peer has neither the host's compatibility field nor its Settings. A model the engine it loads on cannot
 *  run is hidden unless the host's owner shows every engine's models (`showAllEngineModels`); with no engine selected
 *  nothing is. The façade listed every model, and its load mounts startEngine, a manual load that starts on the
 *  selected engine whatever the model: a peer's Load of a .litertlm bundle under llama.cpp, or of a GGUF on vLLM,
 *  cancelled the host's auto-tune, aborted its chats, stopped its model and recorded that model as its last loaded,
 *  for a start that then failed. The peer's user never chose to show such models; the host's owner did not either.
 *  Built once per request, not per model (unlistedForLoading memoizes its registry lookups). */
function hiddenFromPeer(d: Deps): (e: ModelEntry) => Incompatibility | null {
  return unlistedForLoading(d.store.snapshot().showAllEngineModels, d.registry)
}

/** Thrown inside `PATCH /api/link/v1/config`'s `store.update` callback when the second
 *  `applyScopedPatch` pass disagrees with the dry-run. Unreachable today; it exists so that
 *  if it ever DOES happen it aborts the write and surfaces as a 500, rather than committing
 *  nothing and reporting 200. Distinct from `ValueError` so the two cannot be conflated:
 *  one is "your patch was bad" (400), this is "our two passes disagreed" (500). */
class ScopeDriftError extends Error {
  constructor() {
    super('scoped patch validation disagreed between passes')
    this.name = 'ScopeDriftError'
  }
}

/** Mount ONLY the façade's gate. Split out from `registerLinkApi` so `createApp` can put
 *  the gate before the feature-telemetry middleware and the handlers after it: telemetry
 *  must not count a request that was rejected, and a handler registered BEFORE the
 *  telemetry middleware short-circuits it entirely (Hono composes in registration order),
 *  which is why the `link` feature previously only ever recorded 404s. Callers that do not
 *  care about that ordering — every test, and any future embedder — get both from
 *  `registerLinkApi` in one call, unchanged. */
export function registerLinkAuth(app: Hono, d: Deps): void {
  ;(app as unknown as Hono<LinkEnv>).use('/api/link/v1/*', linkAuth(d))
}

/** Mount the Turbo Link façade (ADR-376).
 *
 *  Deliberately NARROW and explicitly versioned: this is the contract two
 *  independently-updated TurboLLM installs agree on. Routes added here mount EXISTING
 *  handlers behind requireCapability — never reimplement a handler, or the façade
 *  becomes a fork that drifts from the internal API it mirrors.
 *
 *  Register AFTER lanAuth in server.ts. linkAuth then exempts nothing (spec §3.3). */
export function registerLinkApi(app: Hono, d: Deps, opts?: { authAlreadyRegistered?: boolean }): void {
  const linkApp = app as unknown as Hono<LinkEnv>
  if (!opts?.authAlreadyRegistered) registerLinkAuth(app, d)
  // The gateway's body cap on everything a peer key can POST, registered right after linkAuth (Hono runs middleware in
  // registration order) so a caller without a valid key is refused before a byte is buffered.
  app.use('/api/link/v1/*', gatewayBodyLimit(d))

  linkApp.post('/api/link/v1/hello', (c) => {
    const key = c.get('linkKey')
    // A legacy key (no grant) is full-access, so it must report EVERY capability —
    // reporting [] would grey out every control on the peer for an otherwise valid key.
    const capabilities = key.grant ? [...key.grant.capabilities] : [...LINK_CAPABILITIES]
    const models = key.grant?.models?.length ? [...key.grant.models] : undefined
    const daemon = d.store.snapshot().daemon as { machineName?: string }
    const body: HelloResponse = {
      machineId: machineId(d),
      machineName: resolveMachineName(daemon.machineName),
      appVersion: d.version,
      linkApiVersions: [...LINK_API_VERSIONS],
      capabilities,
      ...(models ? { models } : {}),
    }
    return c.json(body)
  })

  linkApp.get('/api/link/v1/models', requireCapability('models:use'), (c) => {
    const key = c.get('linkKey')
    const loadedKey = d.manager.status().model?.key ?? null
    // A model the host hides from its own Models screen and pickers because its engine cannot run it (hiddenFromPeer) is
    // left out here too. Not one the host's user hid by hand (config.ts hiddenModels): that hides it from the host's own
    // Library and pickers only, and a peer still lists it.
    const hidden = hiddenFromPeer(d)
    const models = d.scanner.list().models
      .filter((e) => allowsModel(key, e.key) && !hidden(e))
      .map((e) => ({
        key: e.key,
        name: e.name,
        quant: e.quant ?? null,
        nativeCtx: e.nativeCtx ?? null,
        vision: Boolean(e.vision),
        loaded: e.key === loadedKey,
        ...(e.reasoningEfforts ? { reasoningEfforts: e.reasoningEfforts, reasoningEffortDefault: e.reasoningEffortDefault ?? null } : {}),
      }))
    // Deliberately does NOT include `path`. A peer has no business knowing the host's
    // filesystem layout, and it is the kind of field that leaks by accident when a
    // handler spreads the whole entry.
    const daemon = d.store.snapshot().daemon as { machineName?: string }
    return c.json({ machineName: resolveMachineName(daemon.machineName), models })
  })

  /** Stats parity (spec §5.4). The host re-exports its EXISTING status shape; the peer
   *  renders it with the components it already uses for its own engine card. There is no
   *  remote-stats model and no translation layer — both this route and the local
   *  `/api/v1/status` are fed by `buildModelStatus`, which is the only thing that keeps
   *  them from drifting.
   *
   *  Gated on `models:use` rather than being open to any valid key: live t/s, TTFT and
   *  context use describe what the machine's owner is doing right now, and a link that may
   *  not use the models has no business watching them.
   *
   *  `engine.launchCommand` — the engine's absolute binary + model paths — is NOT part of
   *  the shared builder, so it cannot cross here. See status-view.ts. */
  linkApp.get('/api/link/v1/status', requireCapability('models:use'), (c) =>
    c.json(buildModelStatus(d)),
  )

  /** Remote model load (spec §5.3). Mounts the EXISTING `startEngine` — the same function
   *  `POST /api/v1/engine/start` calls — behind `requireCapability`, so eviction, the keep-N
   *  pool, the ComfyUI guard, the auto-tune kill switch and swap serialization are literally
   *  the same code for a peer as for the local UI. Nothing here re-implements a load, and
   *  nothing here adds a second lock: `startEngine` already goes through
   *  `modelRouter.withSwapLock`, so a second remote load queues behind an in-flight one.
   *
   *  Four checks run BEFORE delegating, and all four are façade concerns the local route
   *  has no business carrying:
   *   1. `modelKey` is REQUIRED. `startEngine` treats an empty request as "re-load
   *      `lastLoaded`" (the Engines "Start" button) — a peer must never trigger that by
   *      omission, because the model it would load is one the grant may not even allow.
   *   2. The grant allowlist, exact-match (`allowsModel`) — the same predicate
   *      `GET /api/link/v1/models` filters with, so a peer can only load what it can see.
   *   3. An unknown key is a clean 404. `startEngine` would otherwise fall through to its
   *      transitional path/devModel branch and answer 409 `no_such_model` — a confusing
   *      code for "you named a model I don't have", and one whose branch a remote caller
   *      must never reach at all (it launches a caller-named FILESYSTEM PATH; ADR-139).
   *      Passing `{ modelKey }` alone — never the peer's raw body — is what forecloses it.
   *   4. A model the host hides from the peer (hiddenFromPeer, which GET /api/link/v1/models
   *      filters with too) is 409 `engine_model_mismatch` with the reason, before anything
   *      on the host is stopped: `startEngine` loads it as the host's own Load of a model its
   *      owner chose to show, on the selected engine whatever it is, which a peer never
   *      chose. The gateway's auto-swap refuses the same model for the peer's chat.
   *
   *  The body it returns is `startEngine`'s own `{ ok: true }` / typed error, which carries
   *  no filesystem detail (see engine-lifecycle.ts). */
  linkApp.post('/api/link/v1/models/load', requireCapability('models:load'), async (c) => {
    const key = c.get('linkKey')
    const body = await objectBody(c)
    const modelKey = typeof body.modelKey === 'string' ? body.modelKey.trim() : ''
    if (!modelKey) {
      return c.json({ error: { code: 'invalid_input', message: 'modelKey is required.' } }, 400)
    }
    if (!allowsModel(key, modelKey)) {
      return c.json({ error: { code: 'forbidden', message: `This link may not use '${modelKey}'.` } }, 403)
    }
    const entry = d.scanner.get(modelKey)
    if (!entry) {
      return c.json({ error: { code: 'no_such_model', message: `No model '${modelKey}' on this machine.` } }, 404)
    }
    const hidden = hiddenFromPeer(d)(entry)
    if (hidden) return c.json({ error: { code: 'engine_model_mismatch', message: hidden.message } }, 409)
    return startEngine(c, d, { modelKey })
  })

  /** Remote unload (spec §5.3) — the SAME `stopEngine` `POST /api/v1/engine/stop` calls.
   *
   *  Gated on `models:unload`, which `models:load` deliberately does NOT imply: a token
   *  granted "you may put a model up" was not granted "you may take the host's model down"
   *  while its owner is mid-conversation. They are separate boxes in the mint UI and
   *  separate gates here; capabilities.test.ts pins that they stay distinct. */
  linkApp.post('/api/link/v1/models/unload', requireCapability('models:unload'), (c) =>
    stopEngine(c, d),
  )

  /** Remote downloads (spec §5.7). All three mount `download-lifecycle.ts` — the SAME
   *  functions `/api/v1/downloads` uses — so the queue, the concurrency cap, the disk
   *  check, the split-shard expansion and the DownloadError → status table are literally
   *  one implementation for a peer and for the local UI.
   *
   *  `downloads:read` and `downloads:write` are separate gates and neither implies the
   *  other: watching what a machine is pulling and making it pull something are different
   *  grants. A read without the capability is a NAMED 403, never an empty list — an empty
   *  200 reads as "the host has no downloads" and sends the user debugging the wrong box. */
  linkApp.get('/api/link/v1/downloads', requireCapability('downloads:read'), (c) =>
    c.json({ downloads: listDownloads(d).map(redactDownload) }),
  )

  /** Start a download on the host.
   *
   *  The peer's raw body is NEVER forwarded — the same rule as `models/load` (ADR-139).
   *  Exactly two peer-chosen fields describe WHAT to fetch, and both are validated here:
   *   - `repo` must be a well-formed `owner/name` HF id. `DownloadManager.enqueue` would
   *     also reject a malformed one, but only after resolving a destination directory, and
   *     validating at the boundary is what makes a garbage id a clean 400 instead of a
   *     fault deeper in.
   *   - `rfilename` must be a `.gguf`/`.litertlm` single-file model with no path traversal in it.
   *
   *  Four fields of `EnqueueInput` are deliberately DROPPED rather than passed through:
   *   - `subdir` is `join()`ed onto the host's model dir unsanitised — a peer-supplied
   *     `..` there writes outside it.
   *   - `url` makes the host fetch an arbitrary origin (its own LAN, a cloud metadata
   *     endpoint) and, with `subdir`, to an arbitrary filename.
   *   - `excludeMmproj` is onboarding's internal flag, not part of this contract.
   *   - `folder` sizes a whole-folder download, which needs `subdir`.
   *  `size` and `sha256` ARE accepted: they only ever tighten behaviour (the free-disk
   *  check and the checksum verification). */
  linkApp.post('/api/link/v1/downloads', requireCapability('downloads:write'), async (c) => {
    const body = await objectBody(c)
    const repo = typeof body.repo === 'string' ? body.repo.trim() : ''
    const rfilename = typeof body.rfilename === 'string' ? body.rfilename.trim() : ''
    if (!HF_REPO_ID.test(repo) || !isSafeRepoFile(rfilename)) {
      return c.json(
        {
          error: {
            code: 'invalid_request',
            message: "repo must be a Hugging Face 'owner/name' id and rfilename a .gguf or .litertlm model file in it.",
          },
        },
        400,
      )
    }
    const out = await enqueueDownload(d, {
      repo,
      rfilename,
      ...(typeof body.size === 'number' && Number.isFinite(body.size) && body.size >= 0
        ? { size: body.size }
        : {}),
      ...(typeof body.sha256 === 'string' ? { sha256: body.sha256 } : {}),
    })
    if (!out.ok) return linkDownloadErr(c, out)
    return c.json({ downloads: out.downloads.map(redactDownload) }, 202)
  })

  /** Cancel a download and forget it: `removeDownload` aborts the in-flight stream and
   *  deletes the `.part`.
   *
   *  Works on ANY download, including one the host's own user started. Downloads are
   *  host-owned; there is no per-link ownership model, and inventing one would mean a peer
   *  could see a stuck download in the list it is granted to read and be unable to stop it. */
  linkApp.delete('/api/link/v1/downloads/:id', requireCapability('downloads:write'), (c) => {
    // A media model row needs config:write too (media-generation/workflows SF-31).
    const refusal = mediaRowRefusal(d.downloads, c.req.param('id'), c.get('linkKey'))
    if (refusal) return c.json(refusal, 403)
    const out = removeDownload(d, c.req.param('id'))
    if (!out.ok) return linkDownloadErr(c, out)
    return c.json({ ok: true })
  })

  /** Remote config read (spec §5.8). Returns `scrubConfigForRead`'s ALLOWLIST PROJECTION
   *  of the host's config — never the config object, and never a spread-then-delete of it.
   *  `config-scope.ts` carries the full reasoning; the rule this route embodies is that a
   *  secret or a host path added to `Config` next quarter cannot leak here, because
   *  nothing in this handler can emit a field the projection does not name.
   *
   *  Gated on `config:read` alone: a peer holding `config:write` but not `config:read` is
   *  a legal (if odd) grant, and it does not get to read by writing. */
  linkApp.get('/api/link/v1/config', requireCapability('config:read'), (c) =>
    c.json({ config: scrubConfigForRead(d.store.snapshot()) }),
  )

  /** Remote config write (spec §5.8) — the highest-risk route in the façade.
   *
   *  The body is `{ patch: { '<dotted.path>': value } }` and the peer's paths are NEVER
   *  merged into the config: every one is checked against `WRITABLE_CONFIG_PATHS` first,
   *  and a patch containing any rejected path applies NOTHING. See config-scope.ts for why
   *  each of `apiKeys`, `links`, `telemetry` and `daemon.lanBind` is a full compromise of
   *  the capability model if it lands, and why atomicity is part of the defence rather
   *  than a nicety.
   *
   *  Three answers, deliberately distinct:
   *   - **403** — the patch names a path this link may never write. The rejected paths are
   *     NAMED, for the same reason `requireCapability` names the capability: the peer greys
   *     its own controls off the handshake, so reaching this means the two ends disagree,
   *     and a nameless refusal is undiagnosable.
   *   - **400** — every path is permitted but a VALUE failed its shape check. A different
   *     fact from "you may not touch that", and collapsing the two would tell a peer its
   *     grant was narrower than it is.
   *   - **400 `invalid_config`** — the daemon's own `validate()` rejected the result. The
   *     scope is the outer gate, not a replacement for it; `ValueError.message` is a field
   *     name plus a constraint (never a host path), so it is safe to pass on.
   *
   *  The patch is dry-run against a SNAPSHOT before `store.update` is called at all, so a
   *  refused patch never causes a config.json write. */
  linkApp.patch('/api/link/v1/config', requireCapability('config:write'), async (c) => {
    const body = await objectBody(c)
    const patch = body.patch
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      return c.json(
        {
          error: {
            code: 'invalid_request',
            message: "Body must be { patch: { '<config.path>': value } }.",
          },
        },
        400,
      )
    }

    const dryRun = applyScopedPatch(d.store.snapshot(), patch as Record<string, unknown>)
    if (!dryRun.ok) {
      if (dryRun.rejected.length > 0) {
        return c.json(
          {
            error: {
              code: 'forbidden',
              rejected: dryRun.rejected,
              message: `This link may not write: ${dryRun.rejected.join(', ')}.`,
            },
          },
          403,
        )
      }
      return c.json(
        {
          error: {
            code: 'invalid_value',
            invalid: dryRun.invalid,
            message: `Not an accepted value for: ${dryRun.invalid.join(', ')}.`,
          },
        },
        400,
      )
    }

    try {
      d.store.update((cfg) => {
        // The return value is CHECKED, not discarded. It is the atomicity signal, and the
        // dry-run above already proved this exact patch passes — so a rejection here means
        // the two passes disagreed, which today is impossible (validation is pure and does
        // not read the config) but would become possible the moment a leaf validator turns
        // config-dependent. Throwing aborts `update` before it commits or writes the file,
        // turning a would-be silent no-op-reported-as-200 into a loud failure.
        const second = applyScopedPatch(cfg, patch as Record<string, unknown>)
        if (!second.ok) throw new ScopeDriftError()
      })
    } catch (err) {
      if (err instanceof ScopeDriftError) {
        return c.json(
          {
            error: {
              code: 'internal',
              message: 'The host could not apply that config change.',
            },
          },
          500,
        )
      }
      // The host's own `validate()` message does NOT cross. It was passed through here on
      // the grounds that a `ValueError.message` is "a field name plus a constraint, never a
      // host path" — which is not enforced and is already false: config.ts throws
      // `agent "<id>" writeRoots must be within <dataDir> (v1 invariant)`, an absolute host
      // path, and `validate()` runs over the WHOLE config on every update, so any peer
      // holding `config:write` would collect it on its first patch. The field name is the
      // actionable half and is structured, so compose from that instead.
      return c.json(
        {
          error: {
            code: 'invalid_config',
            ...(err instanceof ValueError ? { field: err.field } : {}),
            message: err instanceof ValueError
              ? `The host rejected that config: '${err.field}' is not valid on it.`
              : 'The host rejected that config.',
          },
        },
        400,
      )
    }
    // The echo is a READ, and write permission is not read permission. A key holding only
    // `config:write` gets the acknowledgement and the list of paths IT just wrote — nothing
    // else. Returning the whole projection unconditionally (as this route first did) handed
    // a write-only token `modelDefaults.*`, `gateway.*` and `daemon.autoGenerateTitles`
    // values it never wrote, quietly contradicting the boundary the GET route above
    // documents. No secret was involved either way — the projection is secret-free — which
    // is exactly why it was easy to miss.
    return c.json({
      ok: true,
      applied: dryRun.applied,
      ...(hasCapability(c.get('linkKey'), 'config:read')
        ? { config: scrubConfigForRead(d.store.snapshot()) }
        : {}),
    })
  })

  linkApp.post('/api/link/v1/chat/completions', requireCapability('models:use'), async (c) => {
    const key = c.get('linkKey')
    const parsed: unknown = await c.req.json().catch(() => ({}))
    // JSON that is not an object: a null threw at the first field read below, a bare 500 from
    // Hono's default handler. Refused as the /v1 route this one hands off to refuses it
    // (gateway.ts), before any gate here reads the body. A body that is not JSON at all still
    // goes on to that route, as before.
    if (!isJsonObject(parsed)) {
      return c.json(
        {
          error: {
            message: NOT_A_JSON_OBJECT,
            type: 'invalid_request_error',
            code: 'invalid_type',
          },
        },
        400,
      )
    }
    const body = parsed as { model?: unknown; stream?: unknown }
    // A model that is not a string threw in resolveRemoteTarget below (its remote-id parse
    // trims it): a bare 500 from Hono's default handler. Refused as the /v1 route this one
    // hands off to refuses it (gateway.ts).
    if (body.model != null && typeof body.model !== 'string') {
      return c.json(
        {
          error: {
            message: 'model must be a string.',
            type: 'invalid_request_error',
            param: 'model',
            code: 'invalid_type',
          },
        },
        400,
      )
    }
    const requested = (body.model as string | null | undefined) ?? ''
    if (requested && !allowsModel(key, requested)) {
      return c.json({ error: { code: 'forbidden', message: `This link may not use '${requested}'.` } }, 403)
    }

    // ── Links do not chain, and say so FIRST (final-review M-3) ──────────────────────────
    // `gatewayV1Handler` carries the authoritative refusal, but it runs after the wake gate
    // below, so a `models:use`-only peer asking for `ThirdBox/model` used to get 503
    // `model_not_loaded` — "this link may not load it" — when the real answer is that no
    // link can serve it at all. Same typed error, same code, decided before any gate that
    // could give a misleading reason. Never `remote = undefined`: clearing it would make
    // the qualified id merely unresolved, which falls through to LOCAL resolution.
    if (requested && d.modelRouter.resolveRemoteTarget(requested)) {
      return c.json(
        {
          error: {
            message:
              `'${requested}' names a machine linked to this one. A linked machine serves ` +
              `only its own local models — link it directly instead.`,
            code: 'link_chaining_unsupported',
          },
        },
        400,
      )
    }

    // Wake gating (spec §5.5). The idle judgement lives HERE because only the host can
    // make it. A peer with models:use but not models:wake may use what is already up;
    // anything else is a TYPED 503 the peer renders as "in use locally", never a
    // generic error the user cannot act on.
    //
    // The loaded/cold comparison is an EXACT key match, deliberately, even though
    // ModelRouter.resolveEntry matches fuzzily downstream: `loaded` is precisely the flag
    // GET /api/link/v1/models already reported to this peer, so the gate answers the
    // question the peer actually asked. A fuzzier test here would let a near-miss id slip
    // past the gate and reach the swap machinery anyway.
    const loaded = d.manager.status().model?.key ?? null
    if (requested && requested !== loaded) {
      // The peer marks a request whose own caller may not load models (link-proxy.ts
      // LINK_NO_LOAD_HEADER). The link may hold models:load or models:wake, but this request
      // gets what a link holding neither gets, decided here on the live state: the peer's own
      // check reads its catalog, which can be a refresh behind an owner's switch. Refused as
      // that check refuses it: final (a retry is refused the same way), and with the type
      // gatewayV1Handler gives a route refusal.
      if (c.req.header(LINK_NO_LOAD_HEADER) !== undefined) {
        c.header('x-should-retry', 'false')
        return c.json(
          {
            error: {
              code: 'model_not_loaded',
              type: 'model_not_loaded',
              message:
                `'${requested}' is not loaded on this machine, and the access token ` +
                `this request came with may not load models.`,
            },
          },
          503,
        )
      }
      if (hasCapability(key, 'models:load')) {
        // Unconditional by design: models:load IS the "you may take the machine" grant.
        // Fall through to the normal auto-swap path.
      } else if (hasCapability(key, 'models:wake')) {
        if (!canWake(hostIdleState(d))) {
          return c.json(
            { error: { code: 'host_busy', message: 'The host is in use locally. Try again shortly.' } },
            503,
          )
        }
      } else {
        // Final and typed, like the marked refusal above: untyped, a peer's /v1/messages reads
        // this 503 as an overloaded host, and its client retries a refusal no retry can change.
        c.header('x-should-retry', 'false')
        return c.json(
          {
            error: {
              code: 'model_not_loaded',
              type: 'model_not_loaded',
              message: `'${requested}' is not loaded on this machine, and this link may not load it.`,
            },
          },
          503,
        )
      }
    }

    // The allowlist binds the model that ANSWERS, not only the `model` string checked above.
    // ModelRouter.route() answers with whatever is loaded when `model` is empty, auto-swap is
    // off, or the name resolves to nothing — so a restricted token could otherwise leave
    // `model` out and be served a model GET /api/link/v1/models hid from it. targetEntry() is
    // route()'s own load-free mirror; when it names no entry, route() can only fall back to
    // the loaded model (or 503 when there is none).
    if (key?.grant?.models?.length) {
      const servedKey = d.modelRouter.targetEntry(requested)?.key ?? loaded
      if (servedKey && !allowsModel(key, servedKey)) {
        const message = requested
          ? `This machine would answer '${requested}' with a model this link may not use.`
          : "This link may use only specific models — name one in 'model'."
        return c.json({ error: { code: 'forbidden', message } }, 403)
      }
    }

    // The SAME function the public /v1/chat/completions mount calls — never a
    // reimplementation. `pathname` is what makes the peer's /api/link/v1 URL behave as
    // the /v1 route it proxies; `origin: 'link'` keeps this out of the local-activity
    // ledger the wake gate above reads.
    const res = await gatewayV1Handler(c, d, { pathname: '/v1/chat/completions', origin: 'link' })
    // Reported HERE and nowhere else: every early return above is a refusal, not a
    // generation. See reportServed's own comment for why the peer stays silent.
    reportServed(d, res.status < 400 ? 'ok' : 'fail', body.stream === true)
    return res
  })
}
