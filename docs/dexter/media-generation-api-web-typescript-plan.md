# Seam plan · media-generation/api · web-typescript

Bound to approved shared contract revision 12 (`specs/media-generation/api/common.md`, `validation/checks.md`, `validation/vectors/*`), target revision 2, phase implementation. 125 criteria: every `MGAP-C-*` sub-criterion. `MGAP-A-*` (Android) is not bound; section 8 notes the one place it touches this target's code.

The branch `dexter/media-generation-api-web-typescript` (head 39c6d274) already holds the verified parent, workflows, chat and gallery builds. This plan builds on them as they are. It is a plan only: no production code and no tests were written. Nothing was run apart from reading the code and specs and the Dexter state command (`run_dexter.py media-generation/api --target web-typescript --full`).

This sub-feature has no screen, so there are no test IDs and no web (vitest) work, unless the owner picks option 2 of SF-66 (a new request-log source label in the Requests panel).

## 1. Assessment of the area

- **The `/v1` gateway is weak.** `turbollm/src/gateway/gateway.ts` has 2255 lines. `gatewayV1Handler` (`:1031`) and the `/v1/messages` handler (`:277-945`) are each one function of more than 600 lines that parses, routes, gates, calls upstream and relays. It has module-level mutable state (`unappliedLogged` `:1001`, `pendingCodeToolCalls` `:1938`) and swallowed catches (`:770`, `:776`, `:782`, `:807`). The engine-slot limit option reaches only `/v1/messages`: `/v1/chat/completions` hard-codes 600 000 ms at `:1533`.
- **The model router is weak.** `gateway/model-router.ts` has 1238 lines. It has its own hold wait (`whileGpuHeld`, `heldRequests`, `gpuHoldChanged`, `:169-234`) beside `ComfyGuard.whenFree`, with a different predicate (see SB-22). `route()` takes no abort signal (SB-26).
- **The ComfyUI guard is weak, but it already has counted holders.** `engines/comfy-guard.ts` provides `acquire/release(holder)`, `holderList`, `whenFree(signal)`, `waitsForGpu`, `modelKeyLoadedOnRelease`, `modelKeyReloading` and `deferLoad`. This plan changes nothing in it. The parent's SB-2 is already queued for the ComfyGuard holder refactor (RP-2/3/15) and is not raised again here.
- **The parent media module is healthy** (`turbollm/src/media/`): a pure domain, injected `MediaClock`, an event hub, `JobIntake`, `GenerationQueue`, `MediaStore`, and the access domain. The new code is a **greenfield** sub-module, `turbollm/src/media/api/`, that reaches the parent only through its existing services.
- **`auth.ts` is weak.** `requiredCapability` is a long if-chain (gallery RP-10), and `lanAuth` picks the refusal shape inline (MGAP-RP-7).

So all new behaviour goes into `media/api/`. The gateway only gets a dispatch line and a hold step at its two routing points, plus the minimal extractions in section 6.

## 2. Shape of the new code: `turbollm/src/media/api/` (new)

Dependencies point inward. `media/api/domain/` imports only `media/domain/*` (pure) and nothing from Hono, Node, SQLite or the gateway. Every timer goes through the parent's `MediaClock`.

### Pure domain (each has a vector file; the test author loads them by path through `media/test/test-support/seam.ts`)

| Module and export | Judged by | Owns |
|---|---|---|
| `domain/api-route.ts`: `routeMediaApi(method: string, path: string): { endpoint: MediaApiEndpoint; videoId?: string } \| { refusal: 'method_not_allowed' \| 'not_found' } \| null`. Also `isMediaApiPath(path): boolean` for `auth.ts`. `MediaApiEndpoint` = `'images.generations' \| 'images.edits' \| 'videos.create' \| 'videos.list' \| 'videos.retrieve' \| 'videos.content' \| 'videos.delete'`. `null` means not media. | `mgap_route` (answer column; the capability column is `auth.ts requiredCapability`) | Exact paths with one trailing slash forgiven. One segment as the ID. A known path with another method gives 405. Anything else under `/v1/videos/` gives 404 (MGAP-C-101). |
| `domain/api-request.ts`: `mediaApiSubmission(request: ApiRequestInput, installed: { workflowIds(mode: Mode): readonly string[] }): ApiSubmission \| ApiRefusal`. `ApiRequestInput = { endpoint; bodyType: 'json' \| 'multipart' \| 'none'; body: unknown; files: { field: string; bytes: Uint8Array }[]; query: Record<string,string>; idempotencyKey?: string }`. It answers `{ ok: true, submission, ignored: string[], responseFormat?: 'b64_json' \| 'url', requestKey: string \| null, imageField?: string }` or `{ ok: false, cause, param?, fields?, values? }`. | `mgap_request` | The field mapping table and every refusal this file owns: content type per endpoint, `size`, `n`, `response_format`, `stream` / `partial_images` / `mask` / a second image / `variant`, `Idempotency-Key`, and numeric strings in multipart. Parent field rules come from calling the parent's pure `validateSubmission` and `sniffContentType`. Parent field names are mapped back to request names (`input_image` to `image` or `input_reference`, `length` to `seconds`), and `param` is the first one (MGAP-C-102, MGAP-C-107). |
| `domain/idempotency-key.ts`: `checkIdempotencyKey(header: string \| undefined): { ok: true; key: string \| null } \| { ok: false }` | `mgap_request` rq-049..052 | 1 to `value:mgap.idempotency_key.max_chars` printable characters. |
| `domain/api-errors.ts`: `apiErrorAnswer(cause: string, protocol: 'openai' \| 'anthropic'): { status; envelope: 'openai' \| 'anthropic' \| 'existing'; type: string; code: string \| null; messageKeys: string[]; marksNoRetry: boolean }`, plus `errorBody(answer, message, param?)` | `mgap_error_map` | One mapping from cause to the Errors table, shared by the images, videos and held text requests (MGAP-C-107). |
| `domain/video-view.ts`: `videoStatus(read: { state: string; percent: number \| null; failure?: { category: string; reason: string } }, previousProgress: number): { status; progress; error; has_completed_at }`. The caller keeps the previous progress per video ID. | `mgap_video_status` | The video status table and the floor on progress. |
| `domain/video-list.ts`: `listVideos(records: VideoRecordView[], caller: { kind: 'loopback' \| 'ungranted' \| 'remote'; identity: string }, query: { limit?: string; after?: string; order?: string }): { object: 'list'; data: string[]; first_id; last_id; has_more }` | `mgap_video_list` | Newest first by created time then ID. `asc` order. `after` cursor. Default and maximum limit. Only API records that are not deleted. A remote credential sees only its own (MGAP-C-043, MGAP-C-046). |
| `domain/reattach.ts`: `class ReattachBook`, constructed with `{ graceMs, timers: { set(fn, ms): unknown; clear(handle): void }, cancel(jobId): void }`. Methods: `open(requestId, { caller, fingerprint, key? }, jobOf: () => string): { job: string; newJob: boolean }`, `close(requestId)`, `answered(requestId)`, `ended(jobId, state)`, `awaitingReattach(jobId): boolean` | `mgap_reattach` | The open-request count, the grace timer, cancel when it fires, and the fingerprint index kept only while a job awaits reattach or within its period after it ended. The book attaches by fingerprint only. Key repeats go through the parent request key (MGAP-C-104, MGAP-C-109). |
| `domain/fingerprint.ts`: `requestFingerprint(endpoint, callerIdentity, fields: Record<string, unknown>, imageDigest: string \| null): string` | `mgap_reattach` (via `ReattachBook`) | An absent field is kept distinct from any value. It covers only the fields that reach the job, plus `n`. |
| `domain/held-wire.ts`: `heldRequestPlan(input: { route: 'chat_completions' \| 'messages' \| 'embeddings'; stream: boolean; swappedOut: boolean; targetIsLocal: boolean }): { held: boolean; opensAtOnce: boolean; openingEvents: string[]; keepalive: 'comment' \| 'ping' \| null }` | `mgap_held_wire` (decision columns; the end column is observed on the daemon) | Whether a `/v1` text request is held, and how its stream opens and is kept alive (MGAP-C-110). |

### Services, data and HTTP

| Module | Layer | Owns | Requirements |
|---|---|---|---|
| `api-caller.ts`: `mediaApiCaller(c, d): ApiCaller`, where `ApiCaller = { kind: 'loopback' \| 'ungranted' \| 'remote'; identity: string; credential: MediaCredential }` | HTTP adapter | Uses `resolveKey`/`grantKind` (as `media/http/credential.ts` does). Identity: loopback is `owner` (the parent's `OWNER`); an ungranted key is its key ID; a remote credential is its key ID (SF-69). | C-031.7, C-046, C-050.3, C-091 |
| `api-strings.ts` | pure | The `mgap.*` Strings table and a fill function (English only, per `accessibility-and-localization`). Parent strings come from `media/strings.ts` `fillString`. | C-060 |
| `api-video-repository.ts` | data | Table `api_videos(id PK = job ID, credential, caller_kind, created_at, deleted_at, request JSON)`, added as a new `SCHEMA_STEPS` entry in `media/store/media-schema.ts`. | C-105, C-106 |
| `image-requests.ts`: `ImageRequests` | service | Image request flow. (1) Check the key against the parent key index (`GenerationQueue.jobForKey`, new read accessor) before availability, then the fingerprint book. (2) Otherwise submit through `media.intake.accept` with origin `{ kind: 'api', request: <endpoint> }`. (3) Wait for the job's end on `media.events` (subscribe, then read the record, so an end that happened already is seen). There is no timeout; the client's abort signal goes to `ReattachBook.close`. (4) Answer from the record. The grace cancel goes through `media.jobs.cancel` (MGEN-C-043); a cancel racing done is the parent's no-op. | C-030, C-031, C-032, C-050.2, C-104, C-109 |
| `image-answer.ts`: `imageAnswer(record, items, format, origin): Response` | HTTP | The Image answer, written as a stream. Base64 is encoded from `media.store.file(id)` in chunks of multiples of 3 bytes and never held whole. `url` is `${origin}/api/v1/media/${id}/file` on the request's scheme, host and port. The `turbollm` block comes from `resolved`, `workflow` and `ignored_fields` joined with the endpoint's ignored fields. | C-010, C-013, C-020.2, C-103 |
| `videos.ts`: `Videos` | service | Create: submit, record, answer at once with the Video object in status `queued`. Retrieve: `media.jobs.status` mapped through `videoStatus`, with an in-memory floor per ID. List. Content: `media.store.file(id, range)` with `byteRange` from `media/gallery/transfer/byte-range.ts`; 206 and 416; `variant`. Delete: cancel, then delete each media item, then mark deleted. Each step is idempotent, and `completeInterruptedDeletes()` runs at boot. | C-040 to C-046, C-105, C-106, C-112 |
| `api-log.ts`: `ApiLog` | service | One request-log entry per request through `d.requestLog`, source per SF-66. Bodies are reduced: file parts, `b64_json` and bytes become their byte size; prompt and negative prompt appear only while `requestLog.captureBodies` is on. One summary line per request on the daemon log: endpoint, status, code, job ID, caller kind, duration. No telemetry. | C-090, C-091, C-111 |
| `http/media-api-handler.ts`: `handleMediaApi(c, d, route): Promise<Response>` | HTTP | Reads the body per endpoint: JSON with the gateway's existing non-object refusal (`NOT_A_JSON_OBJECT`, `invalid_type`); multipart through `media/http/multipart.ts`, with files kept up to just past `value:mgen.input.max_bytes`. Then `mediaApiSubmission`, then the services, with every refusal through `apiErrorAnswer`. No address found in a body is ever fetched. | C-001, C-011 to C-022, C-060, C-102, C-107 |
| `media-api.ts`: `MediaApi` | wiring | Built in `media/media-boot.ts` from the module (`intake`, `jobs`, `queue`, `store`, `events`, `workflows.catalog`) and the clock. Exposed as `MediaWiring.api`. | wiring |

### Gateway: `turbollm/src/gateway/held-requests.ts` (new)

`holdForModel(d, { requestedModel, embeddings, signal }): Promise<HoldOutcome>`, where `HoldOutcome = 'not_held' | 'go' | 'left' | { reloadFailed: string /* model name */ }`.

- **Held when:** `d.comfy?.waitsForGpu()` (a holder claims the GPU, or the guard's reload runs) and the target is local, meaning `d.modelRouter.resolveRemote(requested)` finds no linked machine (a new public read wrapping the existing private method).
- **Wait:** `d.comfy.whenFree(signal)`, with no time limit. It answers `left` when the signal aborted.
- **Reload failed:** after the wait, the answer is `{ reloadFailed }` only when the hold named a model (the latest non-null `modelKeyLoadedOnRelease() ?? modelKeyReloading()` seen during the wait), the request targets that model (`targetEntry(requested)` matches it, or no model is named, or auto-swap is off), and the primary is in `error` with `restartOpts()` naming it. A user load that took the reload's place (MGEN-C-031.3) is therefore not a failure, and the request is routed by today's rules.
- **Anything else** answers `go`, and the request is routed as today.

## 3. Existing files that change

| File | Change | Why |
|---|---|---|
| `turbollm/src/gateway/gateway.ts` `gatewayV1Handler` (`:1031`) | First line: `if (opts.origin !== 'link')` and `routeMediaApi` matches, `return handleMediaApi(...)`. This sits ahead of the Jev, audio and pass-through branches and applies in every availability state. With `d.media` absent it answers `not_configured`. | C-001, C-101 |
| same, OpenAI path at its `route()` call (`:1182`) | `holdForModel` runs before `route()`. **Non-streaming**: wait, then go on unchanged; on `reloadFailed` answer 503 `{ error: { message, type: 'model_not_loaded', code: 'reload_failed' } }` with `x-should-retry: false`. **Streaming chat (`stream: true`) when held**: answer at once with 200 `text/event-stream`, write `: keep-alive` comments every keep-alive interval, and in the background run the hold, then the rest of the handler (extraction R1). An event-stream 200 has its body piped on the same connection without its headers. Any other answer becomes one `data: {"error":...}` line and the stream ends with no `[DONE]`. Not held: today's path, byte for byte (C-081.5). | C-080, C-081, C-082, C-110 |
| same, `/v1/messages` at its `route()` call (`:392`) | The same hold step. A held stream opens with `message_start` naming the requested model, then `pingWhilePending` across the hold, `route()`, the slot wait and the fetch (extraction R2). A refusal or a reload failure becomes one Anthropic `error` event. Non-streaming `reloadFailed` gives 503 `{ type: 'error', error: { type: 'api_error', message } }` with `x-should-retry: false`. | C-080.5, C-081.3, C-082.2, C-082.3 |
| same, `GatewayV1Options` (`:959`), the OpenAI slot wait (`:1533`), `registerGateway` mount (`:955`) | Add `gateAcquireTimeoutMs` and `keepAliveMs` to `GatewayV1Options`. The OpenAI chat slot wait uses `opts.gateAcquireTimeoutMs ?? 600_000`. The `/v1/*` mount passes `opts.gateAcquireTimeoutMs` and `opts.pingIntervalMs`. Production values are unchanged. | test seam named by checks.md (SF-62) |
| `turbollm/src/server.ts` (`createApp`, `:186`), `turbollm/src/boot.ts` (`BootOptions`), `turbollm/src/test-support/test-daemon.ts` | `BootOptions.gateway?: GatewayOptions` is passed to `registerGateway(app, d, opts.gateway)`. This is a test seam only. | contract:mgap-held-streams slot-wait run |
| `turbollm/src/auth.ts` `requiredCapability` (`:791-794`) | `if (isMediaApiPath(path)) return 'media:generate'` goes ahead of `if (path.startsWith('/v1/'))`. | C-070, C-108, `mgap_route` capability column |
| `turbollm/src/auth.ts` `lanAuth` remote-grant refusal (`:1140-1150`) | The media failure body (`failureBody('permission_denied')`) stays for `/api/v1/media*` and `/api/v1/events`. `/v1` media paths get the existing `{ error: { code: 'forbidden', message, capability: 'media:generate' } }`, as the Errors table and em-010 require. | C-070.2, C-070.4 |
| `turbollm/src/media/store/media-schema.ts` (`SCHEMA_STEPS`) | Append one step creating `api_videos`. This is a persisted format change. | C-105, C-106 |
| `turbollm/src/media/queue/generation-queue.ts` | Read accessor `jobForKey(credential, key): string \| null` over `QueueModel.existing`. | C-050, C-109, SB-24 |
| `turbollm/src/media/media-boot.ts`, `media/http/register-media.ts` (`MediaWiring`) | Build `MediaApi`, add `api` to the wiring, run `completeInterruptedDeletes()` after `recover()`. | C-106 |
| `turbollm/src/gateway/model-router.ts` | Public `resolveRemote` read (or an `isRemoteTarget(requested)` wrapper). **Only if the owner decides to fix SB-22/SB-25 now:** `whileGpuHeld` waits on the guard's `waitsForGpu()` / `whenFree()` instead of `gpuHeld()`, and an unresolved name waits during a hold before its fallback. | C-110; SB-22, SB-25 |
| `turbollm/src/observability/request-log.ts`, `turbollm/web/src/lib/types.ts:958`, `web/src/screens/engines/RequestsPanel.tsx` | **Only with SF-66 option 2:** a new source `media` and its label. With option 1 (recommended) there is no change. | C-111 |

No change: `engines/comfy-guard.ts`, `link/link-routes.ts` (the façade registers no media route; `/api/link/v1/images/generations` already answers Hono's 404, kept by a regression test), `media/http/media-routes.ts` (the `url` answer is served by the existing `/api/v1/media/:id/file` with its `media:generate` check), `media/queue/job-intake.ts`.

## 4. Persisted formats

- `api_videos` in the chat database, in the media schema ladder (step 4): `id TEXT PRIMARY KEY` (the job ID), `credential TEXT NOT NULL`, `caller_kind TEXT NOT NULL`, `created_at INTEGER NOT NULL`, `deleted_at INTEGER`, `request TEXT NOT NULL` (the requested `seconds`, `size` and `model` for the Video object before resolution), and the index `(deleted_at, created_at, id)`.
- Nothing else. Grace timers, fingerprints and progress floors are memory only (MGAP-C-104, MGAP-C-105). Media items are the parent's, under origin kind `api`.

## 5. Entry points the tests drive

All on the real daemon. Daemon tests use `tsx --test` under `turbollm/`, for example `cd turbollm && npx tsx --test --test-timeout=60000 "src/media/api/test/*.test.ts"`. Proposed test location: `turbollm/src/media/api/test/` with its harness in `turbollm/src/media/api/test/test-support/`. There are no web tests (no screen; SF-66 option 2 would add a vitest for `RequestsPanel`).

- **api-daemon**: `bootMediaDaemon` / `GpuRig` (`media/test/test-support/media-daemon.ts`, `gpu-rig.ts`) through the real `createApp`, so lanAuth, the body cap and `gatewayV1Handler` all run. It also uses:
  - the test-backend: `media.backends`
  - the manual clock for the grace period: `media.clock`
  - the stand-in engine as the chat model and engine probe
  - the gate-node driver: `gpu-gate-node.ts`, `POST /api/v1/comfyui/acquire|release`
  - the new `gateway: { gateAcquireTimeoutMs, pingIntervalMs }` boot option
- **http client** at:
  - `POST /v1/images/generations`
  - `POST /v1/images/edits`
  - `POST|GET /v1/videos`
  - `GET|DELETE /v1/videos/{id}`
  - `GET /v1/videos/{id}/content`
  - `POST /v1/chat/completions`, `POST /v1/messages`, `POST /v1/embeddings`
  - `/api/v1/media/{id}/file` (`url` answers)
  - `/api/link/v1/images/generations`

  Callers:
  - loopback
  - an ungranted key
  - remote credentials over the LAN ingress (the remote-access caller in the workflows test-support, RP-37 of workflows)
  - a Turbo Link token
- **contract client** (parent): queue snapshot, job status, cancel (the owner's status view), media list, read and delete.
- **request-log reader**: `d.requestLog.list({ bodies: true })` and the captured daemon log (`console.info`).
- **Pure seams**: the domain modules of section 2, one vector file each.

### Method to entry point

| Method | Criteria | Entry point | Layer under test |
|---|---|---|---|
| contract:mgap-dispatch | C-001.1, .3, .4 | `/v1/*` routes, engine probe | `routeMediaApi`, dispatch line |
| contract:mgap-not-configured | C-001.2 | generations, videos with ComfyUI and no address | parent `submit` refusal, `apiErrorAnswer` em-021 |
| flow:mgap-autostart-backend | C-001.5 | generations with comfy-install | parent starter (SF-1 of the parent, already built) |
| contract:mgap-generations-submission | C-010.1, C-011.1-.4, .6, C-012.1 | generations as `remote:A[media:generate]`, test-backend record | `mediaApiSubmission`, intake |
| contract:mgap-image-answer | C-010.2-.5, C-013.1, C-020.2 | generations, edits, media read | `imageAnswer` |
| contract:mgap-request-refusals | C-011.5, .7, C-012.2, .3, C-013.6, C-014.1, C-020.3, .4, C-021.1, .2, C-022.2, C-040.5, C-042.4, C-050.4, C-060.3 | every `mgap_request` case | `mediaApiSubmission`, `checkIdempotencyKey`, `apiErrorAnswer` |
| contract:mgap-edit-upload | C-020.1, C-022.1 | edits, a listener on 127.0.0.2 | multipart read, no fetch |
| contract:mgap-url-answer | C-013.2-.4 | generations over LAN and loopback, `GET <url>` | `imageAnswer` url, parent media file route |
| flow:mgap-url-lifetime | C-013.5 | restart, `media_delete` | parent store |
| measure:mgap-long-holds | C-030.1, C-080.1, .7 | release build, reference machine | whole path (see the note in section 9) |
| contract:mgap-image-held-through-swap | C-030.2, .3 | generations during an unload and a gate hold | `ImageRequests` waits on the end event, not the reload |
| contract:mgap-grace-period | C-031.1-.4, .11, .12 | aborts, manual clock | `ReattachBook`, parent cancel |
| contract:mgap-reattach | C-031.5-.10 | repeats by key and identical body | `jobForKey`, fingerprint |
| contract:mgap-image-job-failure | C-032.1-.3 | comfy-stub failure, owner cancel, oversized output | end mapping |
| contract:mgap-video-create | C-040.1-.4, .6 | `POST /v1/videos` JSON and multipart | `Videos.create` |
| contract:mgap-video-status | C-041.1-.4, .6, .7 | polling retrieve | `videoStatus`, floor |
| flow:mgap-video-restart | C-041.5 | hard kill and real stop | parent recovery, `videoStatus` |
| contract:mgap-video-content | C-042.1-.3 | content with Range | `Videos.content`, `byteRange` |
| contract:mgap-video-list | C-043.1-.4 | list paging | `listVideos`, repository |
| contract:mgap-video-delete | C-044.1-.4 | delete queued, rendering, completed, again | `Videos.delete` |
| contract:mgap-video-without-client | C-045.1 | create, close, later retrieve | the job is independent of the connection |
| contract:mgap-video-visibility | C-046.1-.4 | retrieve, delete and list per caller | `listVideos`, hidden is the same as unknown |
| contract:mgap-idempotency-key | C-050.1-.3 | repeated creates, 5 concurrent | parent request key via `jobForKey`, acceptance lock |
| contract:mgap-error-statuses | C-060.1, .2, .4, .5 | queue full, unreachable, body cap, every error | `apiErrorAnswer`, existing 413 |
| contract:mgap-access | C-070.1-.5 | every media route as nokey, U, G | `requiredCapability`, lanAuth body |
| contract:mgap-link-facade | C-070.6 | `/api/link/v1/images/*` | façade unchanged |
| contract:mgap-held-text | C-080.1, .3, .5, .6, .8, .9, .11 | `/v1/chat/completions`, `/v1/messages`, `/v1/embeddings` in both swap modes | `holdForModel` before `route()` |
| contract:mgap-held-other-model | C-080.12-.14 | X during queue, gate and drain-while-gate holds | `holdForModel` waits on `whenFree` (all holders and the reload) |
| contract:mgap-held-streams | C-080.2, C-081.1-.5 | streams in both protocols, slot-wait run with `gateAcquireTimeoutMs` 2 s | held stream openers (R1, R2) |
| contract:mgap-reload-failed | C-080.4, C-082.1-.5 | the stand-in's `reload: fail` | `reloadFailed` outcome, `apiErrorAnswer` em-026/027 |
| inspect:mgap-log-privacy | C-090.1, .2 | request log and daemon log with captureBodies on and off | `ApiLog` reduction |
| contract:mgap-request-summary-line | C-091.1, .2 | 429 and done requests | `ApiLog` summary |

## 6. Refactors this plan depends on (in scope, no behaviour change, each under existing tests first)

- **R1. Split `gatewayV1Handler` at its routing point.** Move the code from `route()` to the end (`:1182-` end) into `answerRoutedV1(c, d, request, opts)`, where `request` holds the parsed body, the requested model, `isChat`/`isEmbeddings`, the code session and the harness. The held OpenAI stream calls it inside the opened stream. Safety net: `gateway.test.ts`, `gateway.errors.test.ts`, `gateway.stream-backpressure.test.ts`, `gateway.stream-usage.test.ts`, `gateway.request-log.test.ts`, `gateway.link.test.ts` and the `gateway.litert-lm*` suites, unchanged.
- **R2. Extract the `/v1/messages` turn.** Move the code between `route()` and the stream branch (`:404-619`: model name, mapping, `callUpstream`, the log entry) into `prepareAnthropicTurn(...)`. Move the stream body (`:631-809`) into `writeAnthropicStream(stream, turn)`, which takes a `messageStartSent` flag (the code already has `skipMessageStart`). The held path opens the stream first and then runs route, prepare and write inside it. Safety net: `anthropic.test.ts`, `anthropic.cancel.test.ts`, `gateway.queue-ping.test.ts`, `gateway.code-activity.test.ts`, `gateway.thinking-override.test.ts`, `gateway.reasoning-effort.test.ts`, unchanged.
- **R3. Pass the gateway options through** (section 3), with the defaults unchanged.

These are moves, not rewrites. Anything larger (splitting the gateway into parse, route, call and relay modules) is MGAP-RP-1 and is not in this diff. If R2 turns out to need more than a move, the implementer stops and reports it.

## 7. Behaviour this plan does not decide

Written in `SPEC-FEEDBACK.md` under "media-generation/api". Each has a recommended answer, used by default per the owner's preference unless the owner says otherwise:

- **SF-62:** checks.md feasibility notes are outdated. `gateAcquireTimeoutMs` does not exist on `GatewayV1Options` (the plan adds it). The router already holds non-streaming requests since the parent build, so some held-text checks may pass before this target. Informational.
- **SF-63:** a held request for another model when the swapped-out model's reload fails. Recommended: route it by today's rules (no `reload_failed`).
- **SF-64:** the parent category `mode_not_served` is missing from the Errors table. Recommended: 503 `server_error`, code `mode_not_served`, the parent reason.
- **SF-65:** the Video object's `model` value. Recommended: the workflow ID that runs, or `default`.
- **SF-66:** the request-log source of media API entries. Recommended: `openai`, with no web change.
- **SF-67:** embeddings after a swap with auto-swap off (the swap's pool stopper unloads the embedding model and nothing reloads it). Recommended: bind MGAP-C-080.6 and C-082.4 with auto-swap on, and track the auto-swap-off case for the parent.
- **SF-68:** the Android daemon runs this same `gatewayV1Handler`; MGAP-A-001 (not bound here) says it answers 404 `no_endpoint`. Recommended: build that branch now, behind `media.forwarding`, since the spec decides it.
- **SF-69:** the credential identity recorded on API jobs per caller kind. Recommended: loopback `owner`, ungranted key and remote credential by key ID.

## 8. Android note

`MGAP-A-*` is not bound. The dispatcher in `gatewayV1Handler` also runs in the Android daemon (TypeScript, `media.platform: 'android'`, where `media.forwarding` is set). Without SF-68 the phone's daemon would serve the media endpoints through its forwarding backend, which MGAP-A-001 forbids. Proposed: one branch in `handleMediaApi`, so that when `media.forwarding` is set every media route answers 404 with `string:mgap.error.no_endpoint`. It would get a test only if the owner accepts SF-68.

## 9. Notes for the implementer

- **The hold step sits right before `route()`** in both handlers, after the checks that only read the body or the library (bad JSON, `max_tokens`, content errors, the text-classifier check through `targetEntry`, which loads nothing, the audio refusal). Those still answer at once, before any hold: that is today's order, and none of them is a swap refusal.
- **A held request whose client aborts** leaves `whenFree` and must not reach `route()`, so it loads nothing (MGAP-C-080.3, C-080.13 `g_leaver`; SB-26).
- **Image requests never call `route()` and never take the engine-slot gate.** They wait only on the job's end event, which the parent sends before its reload (MGEN-C-105). That is what MGAP-C-030.3 observes.
- **Node's HTTP server:** `@hono/node-server` keeps Node's defaults (`requestTimeout` 300 s applies to receiving the request, `server.timeout` 0). No idle timeout closes a held answer. `measure:mgap-long-holds` is the evidence; nothing to change unless it shows otherwise.
- **MGAP-C-108's "queue's own context"** holds today. No code on the queue's drain path (`GuardGpuHold`, `ComfyGuard.acquire/release/reload`, the backends) reads the request's async-local stores (`modelLoadsRefused`, `remoteGrantRequest`), so a remote credential without `models:load` cannot make the swap or the reload fail. No change is made. MGAP-RP-6 proposes isolating the drain anyway.
- **No new dependency.** Base64 uses Node's `Buffer`, multipart uses `media/http/multipart.ts`, ranges use `media/gallery/transfer/byte-range.ts`. `docs/stack-decision.md` gets one entry before code: "media API on the existing gateway and media module, no new library".

## Suspected bugs

The sweep covered the code this feature touches or relies on:

- `gateway/gateway.ts`: `gatewayV1Handler`, the `/v1/messages` route, `modelNotLoaded`, slot waits
- `gateway/model-router.ts`: `route`, `routeTo`, `whileGpuHeld`, `loadWhenFree`, `notLoadedForCaller`, `doLoad`'s gate checks
- `engines/comfy-guard.ts`: holders, `whenFree`, `waitsForGpu`, the reload
- `media/gpu-hold.ts`, `media/chat-hold.ts`, `chat/held-chat-model.ts`
- `media/media-jobs.ts`, `media/queue/generation-queue.ts`, `job-book.ts`, `job-intake.ts`, `submission-intake.ts`
- `media/http/media-routes.ts`, `credential.ts`, `route-access.ts`, `refusal.ts`
- `auth.ts`: `requiredCapability`, `lanAuth`'s remote grant, `modelLoadsRefused`
- `observability/request-log.ts`, `link/link-routes.ts` route list, `engines/manager.ts` (`target`, `status`)

None is fixed by this plan. The owner decides each one. The parent's SB-2 is already queued for the ComfyGuard holder refactor and is not repeated.

### SB-22: A request held by `route()` with auto-swap off is refused "No model loaded" the moment the hold ends, while the swapped-out model is still reloading

- **Location:** `turbollm/src/gateway/model-router.ts:214-224` (`whileGpuHeld` loops on `gpuHeld()` = `isBlocked() || gpuClaimed()`) and `:262-273` (auto-swap-off branch). Compare `engines/comfy-guard.ts:221-223` (`waitsForGpu` also counts `reloading`).
- **What the code does today:** when the last holder releases, `releaseAll()` clears `held` and starts the reload, which sets `reloading` and fires `changed()`. The router wakes, finds `gpuHeld()` false, calls `route()` again, finds `manager.target()` null (the primary is `stopped` or `starting`), and answers 503 "No model loaded. Load one in TurboLLM."
- **Why it looks wrong:** MGEN-C-031.1 and .4 say a held request is answered after the reload. The router's own wait ignores the reload phase that the guard's `whenFree` includes, so every request held with auto-swap off (or with no model named and auto-swap off) is refused at the end of every swap.
- **How to reproduce:**
  1. Auto-swap off, model M loaded, Settings > ComfyUI gate on.
  2. `POST /api/v1/comfyui/acquire`.
  3. `POST /v1/chat/completions` with no `model`. It stays pending.
  4. `POST /api/v1/comfyui/release`. The request answers 503 `model_not_loaded` "No model loaded" while M is starting.

  In a unit test with the stand-in engine: `route('')` pending, `guard.release()`, and the result is `{ status: 503 }`.
- **Severity:** Medium. A wrong refusal at the end of every swap for auto-swap-off users. Today it also hits `/v1` (this plan's hold step covers `/v1`), `routeTo` callers (Jev endpoints) and the façade.
- **Recommended decision:** fix now in this target as a new criterion with a failing test first. `whileGpuHeld` waits on the guard's `whenFree()` (one predicate, MGAP-RP-10). It is a small change in a file this plan already touches.

### SB-23: With no chat model loaded, the queue renders on a shared GPU without holding it, so a chat or `/v1` request mid-render loads a model onto the GPU ComfyUI is using

- **Location:** `turbollm/src/media/gpu-hold.ts:44-56` (`acquire`: "Nothing to free and nobody holding: the queue runs without a hold") and `media/queue/generation-queue.ts:192-193`.
- **What the code does today:** when no chat model is loaded, `acquire` returns without taking the `queue` holder. `isBlocked()` and `gpuClaimed()` stay false during the render, so `ModelRouter.doLoad` (auto-swap) and `POST /api/v1/engine/start` load a chat model at once. With the gate toggle and the reverse gate on, that load even sends ComfyUI `/free` mid-render. The next job's `acquire` then unloads it again.
- **Why it looks wrong:** the swap exists so the chat model and ComfyUI never share VRAM during a render. MGEN-C-032.1 only says no load or unload is done *by the queue*; it does not say that other loads may run under the render. The result is VRAM contention or an OOM on either side, and a load and unload of the model per job.
- **How to reproduce:**
  1. Shares-GPU on, no model loaded, test-backend holding a render.
  2. Submit a job and wait for `rendering`.
  3. `POST /v1/chat/completions` naming M with auto-swap on. The engine starts M while the job still renders. The queue snapshot shows no hold (`holders: []`).
- **Severity:** Medium (GPU contention or OOM; ComfyUI's cache freed mid-render through `/free`).
- **Recommended decision:** fix later as tracked parent work. It needs a parent spec revision: "the queue holds the GPU whenever the backend shares it, with nothing to unload when no model is loaded". The API spec's "swapped out" follows the parent as it is, so this target builds on today's rule.

### SB-24: A retried submission with the same request key is refused when the backend has since gone unavailable or the workflow changed, although its job exists

- **Location:** `turbollm/src/media/media-jobs.ts:43-50` (availability and mode checks before `queue.submit`), `media/queue/job-intake.ts:22-27` (validation and workflow resolution before submit), `media/queue/generation-queue.ts:80-84` (the key lookup happens only inside `submit`).
- **What the code does today:** a repeat of an accepted request key is checked against today's availability, field rules and workflow resolution before the key index is consulted. If ComfyUI became unreachable, or the workflow's models were removed, the repeat answers `backend_unreachable` or `invalid_input` instead of the existing job.
- **Why it looks wrong:** MGEN-C-012 says a repeated key is answered from the existing job. A forwarding device's retry after a link drop (MGEN-C-007.3) and an API client's `Idempotency-Key` retry (MGAP-C-050.2: "answers 200 with the same media IDs") are exactly the retries made after trouble. A finished job's result is refused because of a later outage.
- **How to reproduce:**
  1. `POST /api/v1/media-generation/jobs` with `request_key: K`, and let it end `done`.
  2. Set the ComfyUI address to a machine that accepts no connection.
  3. Repeat the same submission with `K`. The answer is 503 `backend_unreachable`, not the job's ID.
- **Severity:** Low to Medium (lost results on retry; wrong error).
- **Recommended decision:** for the API path, look up the key first (`GenerationQueue.jobForKey`, section 3). MGAP-C-109 requires that anyway, so it is in scope. Fix the parent's own submit route later as tracked work, with its own criterion.

### SB-25: During a swap, `route()` refuses an unrecognised model name instead of holding it

- **Location:** `turbollm/src/gateway/model-router.ts:276-283` (auto-swap on, `resolveEntry` finds nothing, falls back to `manager.target()`, which is null during the swap).
- **What the code does today:** a request naming an alias the library does not know (for example `gpt-4o`) is normally answered by the loaded model ("so unrecognised aliases don't break clients"). During a swap it answers 503 "No model matching 'gpt-4o' found. Add one in TurboLLM."
- **Why it looks wrong:** MGEN-C-031 says any request needing a chat model is held, not refused. This one needs the loaded model and gets a permanent-sounding refusal that is only true during the swap.
- **How to reproduce:**
  1. Auto-swap on, M loaded, gate acquire.
  2. `POST /v1/chat/completions` with `model: "gpt-4o"`. It answers 503 at once instead of waiting and being answered by M after the release.
- **Severity:** Low (clients with an OpenAI model name hard-coded, a common setup, fail during every swap).
- **Recommended decision:** fix now together with SB-22 (same function, one criterion). `/v1` is already covered by this plan's hold step (MGAP-C-080.1 with any local name). The router fix covers its other callers.

### SB-26: A request held by `route()` whose client has gone still loads its model when the hold ends

- **Location:** `turbollm/src/gateway/model-router.ts:228-234` (`loadWhenFree`) and `:241` (`route` takes no signal); `gateway/gateway.ts:392` and `:1182` (route called without the request's abort signal).
- **What the code does today:** a held `/v1` request for model X waits inside `route()`. If its client disconnects, nothing ends the wait. When the hold ends and M's reload has run, `doLoad(X)` runs for nobody, and with keep-N 1 it evicts the M just reloaded.
- **Why it looks wrong:** a request nobody reads changes what is loaded. The user's model is swapped out right after it came back. MGAP-C-080.3 and C-080.13 (`g_leaver`) require that a held client leaving changes nothing.
- **How to reproduce:**
  1. Auto-swap on, keep-N 1, M loaded, gate acquire.
  2. `POST /v1/chat/completions` naming X, then abort the client after 1 s.
  3. Gate release. The engine log shows M reloaded, then X loaded and M stopped, with no client.
- **Severity:** Medium (evicts the user's model; wasted load).
- **Recommended decision:** `/v1` is fixed by this plan's hold step (the client's signal ends the wait before `route()`; criteria MGAP-C-080.3, C-080.13). Passing an abort signal through `route()`/`routeTo()` for the other callers is tracked as later work (MGAP-RP-5).
