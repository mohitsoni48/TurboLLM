import { negotiateVersion, LINK_API_VERSIONS } from './protocol'
import type { LinkProbe } from './link-state'
import { LINK_CAPABILITIES } from './types'
import type { HelloResponse, LinkCapability, LinkRecord, RemoteDownload, RemoteModel } from './types'
import type { ModelStatusView } from '../services/status-view'

const DEFAULT_TIMEOUT_MS = 8000

/** An error `code` is an identifier the two ends agree on, never prose. Bounded and
 *  character-restricted so a host that puts a sentence (or a path) in that field yields
 *  nothing at all rather than smuggling free text through the machine-readable channel. */
const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/i

/** The machine-readable half of a host's error body — and nothing else.
 *
 *  `error.message` is deliberately NOT read: on the host it is frequently a raw
 *  `Error.message` from the filesystem or network stack, i.e. an absolute path. The peer
 *  has the machine's name and can write its own sentence. `capability` is validated against
 *  `LINK_CAPABILITIES`, so it is one of eight known strings or absent.
 *
 *  Total, like everything else on this class: a non-JSON body, a hostile shape, or a
 *  stream that fails mid-read all yield `{}` rather than throwing. */
async function failureDetail(res: Response): Promise<{ code?: string; capability?: LinkCapability }> {
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) return {}
  try {
    const body = await res.json() as { error?: unknown }
    const err = body?.error
    if (typeof err !== 'object' || err === null || Array.isArray(err)) return {}
    const { code, capability } = err as { code?: unknown; capability?: unknown }
    const known: readonly string[] = LINK_CAPABILITIES
    return {
      ...(typeof code === 'string' && ERROR_CODE.test(code) ? { code } : {}),
      ...(typeof capability === 'string' && known.includes(capability)
        ? { capability: capability as LinkCapability }
        : {}),
    }
  } catch {
    return {}
  }
}

/** The peer's HTTP client for one linked host.
 *
 *  Every method returns a LinkProbe and NEVER throws. That is the whole contract: a
 *  linked host is remote hardware on someone's flaky Wi-Fi or an expiring Kaggle tunnel,
 *  and design invariant 3 says a link failure must never degrade local operation. A
 *  rejected promise escaping this class is a bug, not an edge case.
 *
 *  Every request is timeout-bounded — an unreachable host that accepts a TCP connection
 *  and then never answers is the realistic failure, and an unbounded fetch would hang
 *  the poll loop forever. */
export class LinkClient {
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(
    private readonly rec: Pick<LinkRecord, 'baseUrl' | 'token'>,
    opts?: { timeoutMs?: number; fetchImpl?: typeof fetch },
  ) {
    this.timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.fetchImpl = opts?.fetchImpl ?? fetch
  }

  async hello(): Promise<LinkProbe & { raw?: HelloResponse }> {
    const res = await this.call('/api/link/v1/hello', 'POST')
    if (res.kind !== 'body') return res
    const body = res.body as Partial<HelloResponse>
    const version = negotiateVersion(LINK_API_VERSIONS, body.linkApiVersions)
    if (version === null) {
      return { kind: 'incompatible', theirVersions: Array.isArray(body.linkApiVersions) ? body.linkApiVersions : [] }
    }
    if (typeof body.machineId !== 'string' || !Array.isArray(body.capabilities)) {
      // 200 OK with a shape we don't recognise: a proxy, a captive portal, or an HTML
      // page. Treat as unreachable rather than adopting garbage into the link record.
      return { kind: 'network' }
    }
    return {
      kind: 'ok',
      machineId: body.machineId,
      capabilities: body.capabilities,
      version,
      raw: body as HelloResponse,
    }
  }

  /** The host's model list. Same total contract as `hello()`: it goes through `call()`,
   *  so it never throws and never adopts a garbage shape.
   *
   *  A `models` result is the ONLY one that may populate the catalog — every other kind
   *  means "we do not know what this machine has", which must read as an empty list, not
   *  as a stale one. `http 403` is the normal answer for a token without `models:use`. */
  async models(): Promise<LinkProbe | { kind: 'models'; machineName: string; models: RemoteModel[] }> {
    const res = await this.call('/api/link/v1/models', 'GET')
    if (res.kind !== 'body') return res
    const body = res.body as { machineName?: unknown; models?: unknown }
    if (!Array.isArray(body.models)) return { kind: 'network' }
    const models: RemoteModel[] = []
    for (const raw of body.models) {
      if (typeof raw !== 'object' || raw === null) continue
      const r = raw as Record<string, unknown>
      // A row without a usable key can never be routed to, so it is dropped rather than
      // half-adopted — a `key: undefined` entry would otherwise match a malformed request.
      if (typeof r.key !== 'string' || !r.key) continue
      models.push({
        key: r.key,
        name: typeof r.name === 'string' && r.name ? r.name : r.key,
        quant: typeof r.quant === 'string' ? r.quant : null,
        nativeCtx: typeof r.nativeCtx === 'number' ? r.nativeCtx : null,
        vision: r.vision === true,
        loaded: r.loaded === true,
        ...(Array.isArray(r.reasoningEfforts)
          ? { reasoningEfforts: r.reasoningEfforts.filter((e): e is string => typeof e === 'string'),
              reasoningEffortDefault: typeof r.reasoningEffortDefault === 'string' ? r.reasoningEffortDefault : null }
          : {}),
      })
    }
    return {
      kind: 'models',
      machineName: typeof body.machineName === 'string' ? body.machineName : '',
      models,
    }
  }

  /** The host's live engine/model stats — t/s, TTFT, prefill %, context use (spec §5.4).
   *
   *  Goes through `call()` like every other method, so it inherits the same total
   *  "never throws, never adopts garbage" guarantee; a bespoke fetch here would be a
   *  second, weaker contract for no gain.
   *
   *  The payload is the host's OWN `/api/v1/status` model-stat subset, handed back
   *  untranslated: the peer renders it with the components it already uses locally, so any
   *  reshaping here would be exactly the divergence §5.4 forbids. The only structural check
   *  is that `engine` is an object — enough to reject a proxy's 200 without pretending to
   *  re-validate a shape the host owns. */
  async status(): Promise<LinkProbe | { kind: 'status'; status: ModelStatusView }> {
    const res = await this.call('/api/link/v1/status', 'GET')
    if (res.kind !== 'body') return res
    const body = res.body as { engine?: unknown }
    if (typeof body.engine !== 'object' || body.engine === null || Array.isArray(body.engine)) {
      return { kind: 'network' }
    }
    return { kind: 'status', status: res.body as ModelStatusView }
  }

  /** Ask the host to load `modelKey` (spec §5.3). The host answers 202 the moment the load
   *  is QUEUED, not when it finishes — so `accepted` means "the host took the request", and
   *  the peer learns the outcome from its normal `status()` polling, exactly as the local UI
   *  learns it from `/status`. Nothing here waits on a multi-minute weights load.
   *
   *  Goes through `call()` like every other method, so it inherits the same total
   *  "never throws, never adopts garbage" guarantee. A 403 (no `models:load`, or a model
   *  outside the grant) and a 404 (no such model there) both surface as `http` probes the
   *  caller can render — never as an exception on the poll loop. */
  async load(modelKey: string): Promise<LinkProbe | { kind: 'accepted' }> {
    const res = await this.call('/api/link/v1/models/load', 'POST', { modelKey })
    return res.kind === 'body' ? { kind: 'accepted' } : res
  }

  /** Ask the host to unload whatever it is running. Same `accepted`-means-queued contract
   *  and same total guarantee as `load()`. `http 403` is the normal answer for a token
   *  granted `models:load` but not `models:unload` — the two never imply each other. */
  async unload(): Promise<LinkProbe | { kind: 'accepted' }> {
    const res = await this.call('/api/link/v1/models/unload', 'POST')
    return res.kind === 'body' ? { kind: 'accepted' } : res
  }

  /** The host's download queue (spec §5.7). Goes through `call()` like every other method,
   *  so it inherits the same total "never throws, never adopts garbage" guarantee.
   *
   *  A `downloads` result is the ONLY one that may populate a peer-side list. Everything
   *  else — including `http 403` for a token without `downloads:read` — means "we do not
   *  know what this machine is downloading", which the caller must render as unknown, NOT
   *  as an empty queue. The host draws the same distinction (a missing capability is a 403
   *  there, never a 200 with `[]`), and this is the peer half of it. */
  async downloads(): Promise<LinkProbe | { kind: 'downloads'; downloads: RemoteDownload[] }> {
    const res = await this.call('/api/link/v1/downloads', 'GET')
    if (res.kind !== 'body') return res
    const body = res.body as { downloads?: unknown }
    if (!Array.isArray(body.downloads)) return { kind: 'network' }
    const downloads: RemoteDownload[] = []
    for (const raw of body.downloads) {
      if (typeof raw !== 'object' || raw === null) continue
      const r = raw as Record<string, unknown>
      // A row without an id can never be cancelled, so it is dropped rather than
      // half-adopted — the same rule `models()` applies to a row without a key.
      if (typeof r.id !== 'string' || !r.id) continue
      downloads.push({
        id: r.id,
        name: typeof r.name === 'string' ? r.name : '',
        repo: typeof r.repo === 'string' ? r.repo : '',
        total: typeof r.total === 'number' ? r.total : 0,
        received: typeof r.received === 'number' ? r.received : 0,
        status: typeof r.status === 'string' ? r.status : 'queued',
        error: typeof r.error === 'string' ? r.error : null,
        bytesPerSec: typeof r.bytesPerSec === 'number' ? r.bytesPerSec : 0,
        createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
      })
    }
    return { kind: 'downloads', downloads }
  }

  /** Ask the host to download `rfilename` from HF repo `repo`. `accepted` means the host
   *  QUEUED it, exactly as `load()` means the host queued a load — the peer learns the
   *  outcome from `downloads()` polling, never by waiting on a multi-gigabyte transfer.
   *
   *  Only these fields cross: the host drops `url`/`subdir` outright (they name a fetch
   *  origin and a host directory), so sending them would be a silent no-op. */
  async startDownload(
    repo: string,
    rfilename: string,
    opts?: { size?: number; sha256?: string },
  ): Promise<LinkProbe | { kind: 'accepted' }> {
    const res = await this.call('/api/link/v1/downloads', 'POST', {
      repo,
      rfilename,
      ...(opts?.size === undefined ? {} : { size: opts.size }),
      ...(opts?.sha256 === undefined ? {} : { sha256: opts.sha256 }),
    })
    return res.kind === 'body' ? { kind: 'accepted' } : res
  }

  /** Cancel a download on the host and drop its record. Works on any download the host
   *  has, including one its own user started — downloads are host-owned.
   *
   *  `id` is percent-encoded into the path: an id is host-minted today, but a value with a
   *  `/` or `?` in it must never be able to address a different route. */
  async cancelDownload(id: string): Promise<LinkProbe | { kind: 'accepted' }> {
    const res = await this.call(`/api/link/v1/downloads/${encodeURIComponent(id)}`, 'DELETE')
    return res.kind === 'body' ? { kind: 'accepted' } : res
  }

  /** The host's peer-visible config (spec §5.8).
   *
   *  INTENDED CALLER: task 6, which wires the fleet screens — a remote machine's settings
   *  panel is the only thing that needs this. It has no caller today, and that is why it is
   *  called out here rather than left as unexplained dead code: the alternative was to ship
   *  the host half of §5.8 with no client seam at all, and have task 6 re-derive it.
   *
   *  Goes through `call()` like every other
   *  method, so it inherits the same total "never throws, never adopts garbage" guarantee.
   *
   *  The body is the host's ALLOWLIST PROJECTION (config-scope.ts's `scrubConfigForRead`)
   *  and is handed back UNVALIDATED beyond "it is an object": re-deriving its shape here
   *  would be a second, weaker copy of the host's list that drifts the day a field is
   *  added there. A `config` result is the only one that may populate a peer-side settings
   *  view — `http 403` (no `config:read`) means "we do not know this host's settings",
   *  which must never render as "the host has no settings". */
  async config(): Promise<LinkProbe | { kind: 'config'; config: Record<string, unknown> }> {
    const res = await this.call('/api/link/v1/config', 'GET')
    if (res.kind !== 'body') return res
    const body = res.body as { config?: unknown }
    if (typeof body.config !== 'object' || body.config === null || Array.isArray(body.config)) {
      return { kind: 'network' }
    }
    return { kind: 'config', config: body.config as Record<string, unknown> }
  }

  /** Write a scoped config patch on the host (spec §5.8). `patch` is flat and
   *  dotted-path-keyed, e.g. `{ 'modelDefaults.ctx': 8192 }`.
   *
   *  The host decides what may be written, not this client — it holds the allowlist, and a
   *  peer-side pre-filter would be a second copy of it that drifts. So a path outside the
   *  host's scope comes back as `http 403` (with the rejected paths named in the body the
   *  caller can surface), never as a silent partial write: the host applies the whole patch
   *  or none of it. */
  async writeConfig(patch: Record<string, unknown>): Promise<LinkProbe | { kind: 'accepted' }> {
    const res = await this.call('/api/link/v1/config', 'PATCH', { patch })
    return res.kind === 'body' ? { kind: 'accepted' } : res
  }

  /** Shared request path. Returns a discriminated result so callers never see an
   *  exception: `body` on a parsed 2xx, otherwise an http/network probe.
   *
   *  `json` is sent as a JSON request body when present. Omitted entirely otherwise, so the
   *  existing bodyless GET/POST callers are byte-for-byte unchanged. */
  private async call(
    path: string,
    method: string,
    json?: unknown,
  ): Promise<LinkProbe | { kind: 'body'; body: unknown }> {
    try {
      const res = await this.fetchImpl(`${this.rec.baseUrl}${path}`, {
        method,
        headers: {
          'X-TurboLLM-Auth': this.rec.token,
          accept: 'application/json',
          ...(json === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      // A refusal's TYPE travels with it. Without this, every non-2xx collapsed to a bare
      // status and the peer could not tell "you were not granted models:load" (403) from
      // "ComfyUI is rendering" (409 comfyui_busy) from "the host is in use locally"
      // (503 host_busy) — states the fleet UI renders differently, with different remedies.
      // Only the sanitised code and the capability name cross; see `failureDetail`.
      if (!res.ok) return { kind: 'http', status: res.status, ...(await failureDetail(res)) }
      const ct = res.headers.get('content-type') ?? ''
      if (!ct.includes('application/json')) return { kind: 'network' }
      const parsed: unknown = await res.json()
      // `application/json` guarantees valid JSON, not a useful shape: `null`, an array,
      // or a bare string/number all parse without throwing. A proxy, captive portal, or
      // misconfigured host can hand back any of those on a 200. Guarding here — not just
      // in hello() — means every future method on this class (models(), status(), …)
      // inherits the same total "never throws, never adopts garbage" guarantee.
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { kind: 'network' }
      }
      return { kind: 'body', body: parsed }
    } catch {
      // Covers DNS failure, connection refused, TLS error, timeout abort, and malformed
      // JSON alike. All of them are "we could not talk to it" — never "revoked".
      return { kind: 'network' }
    }
  }
}
