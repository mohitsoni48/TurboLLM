# Checks · media generation API

How every criterion of `common.md` and `android.md` of media-generation/api is observed. Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the harness vocabulary below and take text from the spec's Strings tables (`${string:<key>}`), so the test author can bind them to any stack. This sub-feature has no screen, so there is no `test-ids.json`.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing answer, a missing event or a harness error is a failure, never a skip. Timing values come from the Values tables (`value:<key>`), never from the method. "No job is created" is observed as: the parent queue snapshot and the job list read the same before and after, and test-backend or comfy-stub received no submission.

## Harness

Reused by name from the parent's validation (`specs/media-generation/validation/checks.md`): **comfy-stub**, **comfy-install**, **test-backend**, **chat-model**, **link-pair**, **contract client** (parent contract surface: submit, queue snapshot with queue phase, job status read, job event stream, cancel, model wait state, media read, list, delete), **event log**, **net-capture**, **storage probe**, and the parent's restart rule (real stop; hard kill for crash cases). Added here:

- **api-daemon**: a real daemon booted in the test's own process (`turbollm/src/test-support/test-daemon.ts`), whose `/v1` mount is the real single `/v1` dispatcher (`gatewayV1Handler` in `turbollm/src/gateway/gateway.ts`) behind the real credential middleware and body cap, with **test-backend** as the media backend (it reports that it shares the GPU unless a method says otherwise) and **chat-model** loaded through the real model router and ComfyUI gate. Every `contract:` method runs here unless it names comfy-stub. test-backend is scripted per job: steps, delay per step, percent reports, output files (by fixture path), a held start released by `backend: {release: <job>}`, or a failure with a category and reason. It records every submission it receives (mode, parameters, input image bytes, workflow ID) and every interrupt and removal.
- **http client**: a raw HTTP/1.1 client calling the daemon as a chosen caller: `loopback` (no key, from 127.0.0.1), `ungranted` (an owner API key with no grant), `remote:<name>` (a remote-access credential with the listed capabilities, over LAN access from a second address), `nokey` (from a second address with no key), or `link:<grant>` (a Turbo Link token). It records the status, headers, every body byte with its arrival time, and who closed the connection and when; it can abort the connection at a chosen moment, send requests concurrently, and split an event stream into frames (data lines, comment lines, named events). It applies no timeout of its own unless a step sets one.
- **sdk client**: the official OpenAI client library (and the Anthropic one for `/v1/messages`) pointed at the daemon with a client-side timeout longer than the step, recording what the library returns or raises.
- **engine probe**: chat-model's engine wrapped so the harness records every request that reaches the engine (path, method, time) and can answer chat completions, messages and embeddings with fixed replies. With **chat-model**'s load delay it keeps the queue phase `reloading` observable; `reload: fail` makes the next load of the swapped-out model fail (the model file made unreadable after the unload, as in the parent's flow:mgen-reload-failure).
- **gate-driver**: calls the ComfyUI gate node's acquire and release as ComfyUI would (the parent's flow:mgen-gate-node-shared-hold), with no media job.
- **swap modes**: held-request methods run once per mode unless they say otherwise. `swap: queue`: a test-backend job is rendering and held, so the queue holds the gate with the chat model unloaded (queue phase `running`). `swap: gate`: gate-driver has acquired the GPU for a direct ComfyUI render, no media job exists, and the queue phase reads idle. Both are "swapped out" by this file's Terms and MGAP-C-110 (the gate's load block). The pending parent change that holds `/v1` requests during a direct ComfyUI render makes `swap: gate` the parent's rule as well; these methods hold in both cases.
- **request-log reader**: reads the daemon's request log entries (the store behind the gateway's existing request log) and the daemon's log file.
- **clock-shift**: runs the daemon with its wall clock offset by a value the test can advance without a restart (a time namespace or a fake-time preload).
- **phone**: the Android app on a device or emulator, with its daemon and on-device server ports forwarded to the test host; desktop host H of **link-pair** is its media host.
- **long-text**: `{repeat: text, count: n}` stands for `text` repeated `n` times, as in the vector files.

Fixtures: `fixtures/video-with-metadata.mp4` (from `python3 -B tools/reference/mgap_fixtures.py`; `--check` fails on drift). Images are the parent's fixtures: `output-with-metadata.png` (ComfyUI prompt and workflow text chunks), `output-second.png`, `input-4x4.png`, `output-text-named.png` (text under a PNG name), each named below by file name. A PNG of more than `value:mgen.input.max_bytes` bytes is written at test time.

## Feasibility in the shipped app

Checked at revision 6 against the code the criteria touch. No media generation code exists yet, so every new endpoint fails its check today; the list records the existing behaviour the spec keeps or replaces, so each check can fail for the reason it names:

- `turbollm/src/gateway/gateway.ts`: `gatewayV1Handler` is the single `/v1` dispatcher; the classification and speech-to-text endpoints are dispatched in it ahead of the pass-through, which is where these endpoints go. Today any other `/v1` path, including `/v1/images/generations`, is passed to the engine, so contract:mgap-dispatch's engine probe fails against today's code. The `/v1/*` body cap (`gatewayBodyLimit`) defaults to 128 MB, above `value:mgen.input.max_bytes`, so MGAP-C-020.4's 400 is reachable before the 413 of MGAP-C-060.4; its 413 body is `{error: {message, type: invalid_request_error, code: request_too_large}}`. The non-object JSON refusal (`invalid_type`) exists for chat completions and embeddings. `modelNotLoaded` answers type `model_not_loaded` and sets `x-should-retry: false` on permanent refusals. The engine-slot gate's acquire has a 600-second limit (overridable through `GatewayV1Options.gateAcquireTimeoutMs`, used by contract:mgap-held-streams), and `/v1/messages` sends `ping` every `DEFAULT_PING_INTERVAL_MS` (10 s, `gateway/anthropic.ts`), equal to `value:mgap.keepalive_s`.
- `turbollm/src/gateway/model-router.ts`: while the gate holds the GPU the router answers 503 "ComfyUI is rendering — ..." (for the model loaded on release, for a model reloading, and while loads are blocked). These are the refusals MGAP-C-080 replaces, so every held-text check fails against today's code in both swap modes. Checked again at revision 10: the gate-held refusal (`HELD_FOR_GPU`, and the `isBlocked()` refusal of loads) is what a request for another local model receives today during a gate-only hold and after the queue drains while the gate node holds, so contract:mgap-held-other-model fails against today's code.
- `turbollm/src/engines/comfy-guard.ts`: `isBlocked`, `modelKeyLoadedOnRelease` and `modelKeyReloading` are the gate states that both swap modes drive.
- `turbollm/src/auth.ts`: `requiredCapability` maps every `/v1/` path to `models:use` today, so contract:mgap-access's 403 for a `models:use`-only credential fails against today's code. The existing 403 body is `{error: {code: forbidden, message, capability}}`, which names `media:generate` in `capability`. A credential without `models:load` runs `/v1` with model loads refused; MGAP-C-080.8 and MGAP-C-070.5 replace that refusal with holding.
- `turbollm/src/link/link-routes.ts`: the Turbo Link façade registers its own routes (hello, models, status, chat completions and the rest) and no media route; with Turbo Link turned off (config `turboLink`) every façade route answers 403, so contract:mgap-link-facade turns it on.
- `turbollm/src/config/settings-schema.ts`: "Log prompts and responses" is `requestLog.captureBodies`.
- `android/turbollm-sdk/src/main/kotlin/dev/turbollm/sdk/server/OpenAiRoutes.kt` and `ErrorJson.kt`, `android/composeApp/src/androidMain/kotlin/com/turbollm/app/TurboLLMBootstrap.kt`: the phone runs two servers, its daemon (the same gateway, which today passes an unknown `/v1` path to its engine: a relayed 404 with a model loaded, 503 `model_not_loaded` with none) and the SDK's local server (which serves only `/v1/models` and `/v1/chat/completions` and answers any other path 404 `not_found` in the OpenAI envelope). flow:mgap-android-not-served calls both, with and without a model loaded, so the daemon's 503 with no model loaded and its relay to the engine with one loaded fail it. Checked again at revision 10: `ErrorJson.kt` answers an unrouted call 404 `not_found` with "This server has no endpoint {method} {path}.", the text of `string:mgap.error.no_endpoint`, so MGAP-A-001.4 holds on the SDK server today and is kept as a guard for later routes (MGAP-A-101).

## Methods

### contract:mgap-dispatch
**Criteria:** MGAP-C-001.1, MGAP-C-001.3, MGAP-C-001.4
**Preconditions:** api-daemon; chat-model loaded and engine probe recording; test-backend ready and holding every job.
**Steps:**
```yaml
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "a red fox"}, save: gen, wait: false}
- contract: {call: queue_snapshot, save: after_gen}
- http: {as: loopback, GET: /v1/images/generations, save: wrong_method}
- http: {as: loopback, POST: /v1/videos/job_9a01/remix, json: {prompt: "again"}, save: remix}
- forEach: {case: "every case of vectors/mgap_route.json whose server is daemon"}
  do:
    - http: {as: loopback, method: $case.method, path: $case.path, json: {prompt: "x"}}
- contract: {call: queue_snapshot, save: end}
```
**Observed:** `after_gen` holds one job of mode text to image and origin kind `api`, and the engine probe recorded no request at any time in the run (MGAP-C-001.1). `wrong_method` is 405 with `error.code` `method_not_allowed` and `${string:mgap.error.method_not_allowed}` naming the path and method (MGAP-C-001.3). `remix` is 404 with code `not_found`, and the queue gained no job for it (MGAP-C-001.4). Every route case answers as its vector: a media endpoint, 405 or 404, and never reaches the engine probe. Model: `mgap_route/rt-001` to `rt-017`.

### contract:mgap-not-configured
**Criteria:** MGAP-C-001.2
**Preconditions:** api-daemon with the ComfyUI backend selected and no ComfyUI address set (instead of test-backend); chat-model loaded.
**Steps:**
```yaml
- contract: {call: queue_snapshot, save: before}
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "a red fox"}, save: answer}
- http: {as: loopback, POST: /v1/videos, json: {prompt: "waves"}, save: video}
- contract: {call: queue_snapshot, save: after}
```
**Observed:** both answers are 503 with type `server_error` and code `not_configured`, and the message holds `${string:mgen.error.not_configured}` followed by `${string:mgen.setup.open_settings}`; `after` equals `before`; the engine probe recorded no request. Model: `mgap_error_map/em-021`.

### flow:mgap-autostart-backend
**Criteria:** MGAP-C-001.5
**Preconditions:** daemon with the ComfyUI backend; ComfyUI address on this machine; comfy-install as the install location, whose launcher starts comfy-stub after 5 s; comfy-stub not running.
**Steps:**
```yaml
- events: {subscribe: s1}
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "a red fox"}, save: answer}
```
**Observed:** `answer` is 200 with one `data` entry; s1 shows the job passing through stage `${string:mgen.stage.starting_backend}` before rendering; comfy-install recorded exactly one launch. Negative: with comfy-install set to never answer, the request answers 503 with code `backend_start_failed` after `value:mgen.backend.start_timeout_s`.

### contract:mgap-generations-submission
**Criteria:** MGAP-C-010.1, MGAP-C-011.1, MGAP-C-011.2, MGAP-C-011.3, MGAP-C-011.4, MGAP-C-011.6, MGAP-C-012.1
**Preconditions:** api-daemon; test-backend ready with workflow `flux-dev` installed for text to image besides the mode's default; renders take 1 s and write `output-with-metadata.png`.
**Steps:**
```yaml
- forEach: {case: "every accepted images.generations case of vectors/mgap_request.json"}
  do:
    - contract: {call: queue_snapshot, save: before}
    - http: {as: remote:A[media:generate], POST: /v1/images/generations, json: $case.input.body, save: answer}
    - contract: {call: status, job: $answer.turbollm.job_id, save: record}
```
**Observed:** for every case exactly one job was added between `before` and the answer, and its record and the submission test-backend received equal the case's `submission` field by field: rq-001 gives mode text to image, origin kind `api`, width 768, height 512, seed 7 and credential identity remote A (MGAP-C-010.1); rq-002 carries negative prompt `blur` and steps 30 unchanged (MGAP-C-011.1); rq-003 ran workflow `flux-dev` and the answer's `turbollm.workflow` names it (MGAP-C-011.2); rq-004 and rq-005 ran the mode's default workflow and `ignored_fields` contains `model` (MGAP-C-011.3); rq-006 and rq-007 sent no width or height to the workflow and the answer's `turbollm.size` is the size the workflow resolved (MGAP-C-011.4); rq-011 and rq-012 are accepted and `turbollm.ignored_fields`, compared as a set, equals the case's list (MGAP-C-011.6); rq-007 (no `n`) and rq-016 (`n` 1) each add exactly one job (MGAP-C-012.1).

### contract:mgap-image-answer
**Criteria:** MGAP-C-010.2, MGAP-C-010.3, MGAP-C-010.4, MGAP-C-010.5, MGAP-C-013.1, MGAP-C-020.2
**Preconditions:** api-daemon; test-backend ready; workflow A writes `output-with-metadata.png`, workflow B writes `output-with-metadata.png` then `output-second.png`.
**Steps:**
```yaml
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "a red fox", model: A, ignored_extra: 1}, save: one}
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "a red fox", model: B}, save: two}
- http: {as: loopback, POST: /v1/images/edits, multipart: {prompt: "night", image: input-4x4.png}, save: edit}
- contract: {call: status, jobs: [one, two, edit], save: records}
- contract: {call: media_read, items: "every media ID of the three answers", save: stored}
```
**Observed:** each answer is 200; `created` equals its job's creation time in whole seconds since the epoch; `data` has one entry per media item of the job, in the job's order (MGAP-C-010.2). Each `b64_json` decodes to bytes identical to the stored item and to the fixture, including the `prompt` and `workflow` text chunks (MGAP-C-010.3). The `turbollm` block carries the job ID, the media IDs, mode, the resolved size, seed and steps, the workflow name and version that ran, and `ignored_fields` containing `ignored_extra` (MGAP-C-010.4). `two` has two `data` entries, the first decoding to `output-with-metadata.png` and the second to `output-second.png` (MGAP-C-010.5). No answer carries `response_format`, and every `data` entry has `b64_json` and no `url` (MGAP-C-013.1). `edit` has the same shape with `turbollm.mode` `image_to_image` (MGAP-C-020.2).

### contract:mgap-request-refusals
**Criteria:** MGAP-C-011.5, MGAP-C-011.7, MGAP-C-012.2, MGAP-C-012.3, MGAP-C-013.6, MGAP-C-014.1, MGAP-C-020.3, MGAP-C-020.4, MGAP-C-021.1, MGAP-C-021.2, MGAP-C-022.2, MGAP-C-040.5, MGAP-C-042.4, MGAP-C-050.4, MGAP-C-060.3
**Preconditions:** api-daemon; test-backend ready; two jobs queued and held; one completed video V for the content case.
**Steps:**
```yaml
- forEach: {case: "every case of vectors/mgap_request.json"}
  do:
    - contract: {call: queue_snapshot, save: before}
    - http: {as: loopback, endpoint: $case.input.endpoint, video: V, body: $case.input, save: answer}
    - contract: {call: queue_snapshot, save: after}
```
**Observed:** every refused case answers the case's status, `type`, `code`, and `param` where the case gives one, with the message from the case's string key (placeholders filled), and `after` equals `before` with nothing received by test-backend; every accepted case adds one job (or, for content, answers 200). By criterion: rq-008, rq-009 400 `invalid_input` `param` `size` (MGAP-C-011.5); rq-013 400 `invalid_input` `param` `prompt` with a message naming both prompt and steps, while boundary rq-014 is accepted (MGAP-C-011.7); rq-017 400 `unsupported_parameter` `param` `n` with `${string:mgap.error.n_unsupported}` (MGAP-C-012.2); rq-018 and rq-019 400 `param` `n` (MGAP-C-012.3); rq-022 400 `invalid_input` `param` `response_format` (MGAP-C-013.6); rq-023 400 `unsupported_parameter` `param` `stream` (MGAP-C-014.1); rq-027 400 `invalid_input` `param` `image` (MGAP-C-020.3); rq-028, rq-029, rq-030 400 `invalid_input` `param` `image`, boundary rq-031 accepted (MGAP-C-020.4); rq-032 400 `param` `mask` (MGAP-C-021.1); rq-033 400 `param` `image` (MGAP-C-021.2); rq-035 400 `invalid_content_type` (MGAP-C-022.2); rq-042, rq-043 400 `invalid_input` `param` `seconds`, boundary rq-044 accepted (MGAP-C-040.5); rq-046 400 `unsupported_parameter` `param` `variant` (MGAP-C-042.4); rq-049, rq-050, rq-052 400 with `${string:mgap.error.idempotency_key}`, boundary rq-051 accepted (MGAP-C-050.4); rq-053 400 with code `invalid_type` and the gateway's existing body (MGAP-C-060.3). Model: every `mgap_request` case.

### contract:mgap-edit-upload
**Criteria:** MGAP-C-020.1, MGAP-C-022.1
**Preconditions:** api-daemon; test-backend ready; net-capture on the daemon; a listener on 127.0.0.2:8099 recording every connection attempt.
**Steps:**
```yaml
- http: {as: loopback, POST: /v1/images/edits, multipart: {prompt: "night", image: input-4x4.png}, save: edit}
- http: {as: loopback, POST: /v1/images/edits, json: {prompt: "night", image: "http://127.0.0.2:8099/fox.png", images: [{image_url: "http://127.0.0.2:8099/b.png"}]}, save: json_edit}
- wait: {seconds: 5}
```
**Observed:** `edit` created one job of mode image to image whose input image, as test-backend received it, is byte-identical to `input-4x4.png` (MGAP-C-020.1). `json_edit` is 400 with code `invalid_content_type` and `${string:mgap.error.invalid_content_type}`, no job was created, the listener recorded no connection, and net-capture shows no connection to 127.0.0.2 (MGAP-C-022.1). Model: `mgap_request/rq-025`, `rq-026`, `rq-034`.

### contract:mgap-url-answer
**Criteria:** MGAP-C-013.2, MGAP-C-013.3, MGAP-C-013.4
**Preconditions:** api-daemon reachable on loopback and on its LAN address with LAN access on; test-backend writes `output-with-metadata.png`; a remote credential R with `media:generate`.
**Steps:**
```yaml
- http: {as: remote:R[media:generate], via: lan, POST: /v1/images/generations, json: {prompt: "a red fox", response_format: url}, save: answer}
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "a red fox", response_format: url}, save: local}
- http: {as: remote:R[media:generate], via: lan, GET: $answer.data[0].url, save: fetched}
- http: {as: nokey, via: lan, GET: $answer.data[0].url, save: anonymous}
```
**Observed:** every `data` entry of `answer` has an absolute `url` whose scheme, host and port are the LAN address the request used, and no `b64_json`; `local`'s URL uses 127.0.0.1 and the loopback port (MGAP-C-013.2). `fetched` is 200 with an image content type and bytes identical to the stored item (MGAP-C-013.3). `anonymous` is 401 (MGAP-C-013.4). Model: `mgap_request/rq-021`.

### flow:mgap-url-lifetime
**Criteria:** MGAP-C-013.5
**Preconditions:** daemon under clock-shift with test-backend; an image request with `response_format` `url` answered; the returned URL saved.
**Steps:**
```yaml
- clock: {advance: "8 days"}
- restart: {daemon: real-stop}
- http: {as: loopback, GET: $url, save: week_later}
- contract: {call: media_delete, item: $media_id}
- http: {as: loopback, GET: $url, save: after_delete}
```
**Observed:** `week_later` is 200 with bytes identical to the item; `after_delete` answers as the parent media read answers a deleted item (MGEN-C-054), and the URL carries no expiry parameter.

### measure:mgap-long-holds
**Criteria:** MGAP-C-030.1, MGAP-C-080.1, MGAP-C-080.7
**Device:** desktop reference machine. **Build:** release, no timeout setting changed from its default (engine-slot wait 600 s).
**Procedure:** chat-model loaded, shares GPU on, comfy-stub as the backend. Run 1 (`swap: queue`): job A renders for 15 minutes with a progress event every 5 s; right after A starts, send an image request B from the http client (no client timeout) and a non-streaming chat completion C1. Run 2: job A renders for 20 minutes; at its start send a non-streaming chat completion C2. Run 3 (`swap: gate`): gate-driver holds the GPU for 20 minutes; at its start send a non-streaming chat completion C3, then release. Sample every request once a minute.
**Reports:** pass when B is answered 200 with its image after A ends, with no 503 and no timeout or close from the daemon at any sample (MGAP-C-030.1); C1 is answered 200 after the reload, and no answer or stream byte at any time is a 503, `engine_busy` or a "ComfyUI is rendering" refusal (MGAP-C-080.1); C2 and C3, held longer than the 600-second engine-slot wait, are answered 200 after the reload with no `engine_busy` (MGAP-C-080.7). Any refusal or daemon-side close is a fail, reported with the minute it happened.

### contract:mgap-image-held-through-swap
**Criteria:** MGAP-C-030.2, MGAP-C-030.3
**Preconditions:** api-daemon; chat-model M loaded, its next load delayed by 10 s; test-backend shares the GPU; renders take 2 s; the harness samples the queue snapshot every 100 ms.
**Steps:**
```yaml
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "first"}, save: first, wait: false}
- waitFor: {engine: "unload of M started"}
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "last"}, save: last, wait: false}
- await: [first, last]
- wait: {until: "engine reports M loaded"}
- run: gate
  do:
    - gate_acquire
    - http: {as: loopback, POST: /v1/images/generations, json: {prompt: "during gate"}, save: gated}
    - gate_release
```
**Observed:** `first`, made while M was unloading, and `gated`, made while the gate node held the GPU, are answered 200 with their image, and no answer or header carries `engine_busy` (MGAP-C-030.2). `last`, the request of the queue's last job, is answered 200 before the engine reports M loaded, at a moment the queue snapshot reads phase `reloading` (MGAP-C-030.3).

### contract:mgap-grace-period
**Criteria:** MGAP-C-031.1, MGAP-C-031.2, MGAP-C-031.3, MGAP-C-031.4, MGAP-C-031.11, MGAP-C-031.12
**Preconditions:** api-daemon; test-backend holds every job until released; times relative to the close are measured from the client's abort.
**Steps:**
```yaml
- run: queued
  do:
    - "job R running; image request q1 queued behind it; jobs q2, q3 queued behind q1"
    - http: {abort: q1, after: "q1 is queued"}
    - sample: {every: "1 s", for: "value:mgap.disconnect_grace_s + 5 s", read: [queue_snapshot, status q1]}
- run: rendering
  do:
    - "image request r1 rendering, test-backend reporting a step every second and set to run 2 x value:mgap.disconnect_grace_s"
    - http: {abort: r1}
    - sample: {every: "1 s", for: "value:mgap.disconnect_grace_s + 5 s", read: [status r1, backend log]}
- run: done
  do: ["image request d1 answered done", {http: {abort: d1, after: "the answer headers"}}]
- run: shared_key
  do:
    - "two image requests k1, k2 with Idempotency-Key K, both open on one job"
    - http: {abort: k1}
    - backend: {release: job, after: "2 x value:mgap.disconnect_grace_s"}
- run: second_period
  do:
    - "image request s1 rendering; abort s1; at 50 s an identical request s2 reattaches; abort s2 at 55 s"
    - sample: {every: "1 s", for: "130 s", read: [status s1]}
- run: different_prompt
  do: ["image request p1 queued; abort p1; at 20 s the same caller sends p2 with another prompt"]
```
**Observed:** queued: for `value:mgap.disconnect_grace_s` seconds q1 stays queued at its position, then ends cancelled, q2 and q3's jobs-ahead counts each drop by one at that moment, and test-backend never received q1 (MGAP-C-031.1). rendering: test-backend keeps receiving progress for r1 through the period, then records one interrupt; r1 ends cancelled and the media list and storage probe hold no item for it (MGAP-C-031.2). done: d1's media item stays in the store with origin kind `api` after the close (MGAP-C-031.3). shared_key: no grace timer starts (the job never reads awaiting reattach and is never cancelled), and k2 receives 200 with the job's images (MGAP-C-031.4). second_period: s1's job is not cancelled 60 s after the first close, and is cancelled at the end of a full period counted from s2's close (MGAP-C-031.11). different_prompt: p2 creates a new job, and p1's job is still cancelled when its period ends (MGAP-C-031.12). Model: `mgap_reattach/ra-001` to `ra-005`, `ra-012` to `ra-014`.

### contract:mgap-reattach
**Criteria:** MGAP-C-031.5, MGAP-C-031.6, MGAP-C-031.7, MGAP-C-031.8, MGAP-C-031.9, MGAP-C-031.10
**Preconditions:** api-daemon; test-backend set to render each job for 90 s; remote credentials A and B with `media:generate`; every request uses the same prompt, size and seed unless a step says otherwise.
**Steps:**
```yaml
- run: by_key
  do: [{http: {as: remote:A, key: K1, save: a1}}, "abort a1 while rendering", {wait: 30 s}, {http: {as: remote:A, key: K1, save: a2}}]
- run: identical
  do: [{http: {as: remote:A, save: b1}}, "abort b1 while rendering", {wait: 30 s}, {http: {as: remote:A, save: b2}}]
- run: other_caller
  do: [{http: {as: remote:A, save: c1}}, "abort c1", {wait: 30 s}, {http: {as: remote:B, save: c2}}]
- run: still_connected
  do: [{http: {as: remote:A, save: d1}}, {wait: 5 s}, {http: {as: remote:A, save: d2}}]
- run: after_period
  do: [{http: {as: remote:A, save: e1}}, "abort e1", {wait: "value:mgap.disconnect_grace_s + 15 s"}, {http: {as: remote:A, save: e2}}]
- run: ended_meanwhile
  do: ["render set to 20 s", {http: {as: remote:A, json: {response_format: b64_json}, save: f1}}, "abort f1", "job ends done at 20 s", {http: {as: remote:A, json: {response_format: url}, save: f2, at: 40 s}}]
```
Each run reads the queue snapshot before and after every request.
**Observed:** by_key: a2 is answered 200 with a1's job's images and the queue gained no job (MGAP-C-031.5). identical: b2, with no key, is answered 200 with b1's job's images and no job was created (MGAP-C-031.6). other_caller: c2 creates a new job, and c1's job ends cancelled when its period ends (MGAP-C-031.7). still_connected: d2 creates a second job and both are answered with their own images (MGAP-C-031.8). after_period: e2 creates a new job, and e1's job reads cancelled (MGAP-C-031.9). ended_meanwhile: f2 is answered 200 with f1's job's images and its `data` entries carry `url` only, the reattaching request's format (MGAP-C-031.10). Model: `mgap_reattach/ra-006` to `ra-011`, `ra-018`.

### contract:mgap-image-job-failure
**Criteria:** MGAP-C-032.1, MGAP-C-032.2, MGAP-C-032.3
**Preconditions:** api-daemon with comfy-stub as the backend (so ComfyUI's own failure text reaches the job).
**Steps:**
```yaml
- stub: {next: {executionError: "KSampler: CUDA out of memory"}}
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "fails"}, save: failed}
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "cancel me"}, save: cancelled, wait: false}
- contract: {call: cancel, as: owner, job: "cancelled's job", from: "status view"}
- stub: {next: {output: "media-over-limit.mp4"}}
- http: {as: loopback, POST: /v1/images/generations, json: {prompt: "too big"}, save: too_large}
```
**Observed:** `failed` is 502 with type `server_error`, code `backend_failed` and a message holding the parent reason with ComfyUI's text (MGAP-C-032.1). `cancelled` is 409 with code `cancelled` and `${string:mgap.error.cancelled}` (MGAP-C-032.2). `too_large` is 502 with code `output_too_large` (MGAP-C-032.3). Model: `mgap_error_map/em-013`, `em-017`, `em-019`, `mgap_reattach/ra-017`.

### contract:mgap-video-create
**Criteria:** MGAP-C-040.1, MGAP-C-040.2, MGAP-C-040.3, MGAP-C-040.4, MGAP-C-040.6
**Preconditions:** api-daemon; chat-model loaded; test-backend shares the GPU; one video job already rendering and held; one image job queued behind it.
**Steps:**
```yaml
- http: {as: loopback, POST: /v1/videos, json: {prompt: "waves"}, save: t2v, timed: true}
- contract: {call: status, job: $t2v.id, save: record}
- http: {as: loopback, POST: /v1/videos, multipart: {prompt: "waves", input_reference: input-4x4.png}, save: i2v, timed: true}
- http: {as: loopback, POST: /v1/videos, json: {prompt: "waves", seconds: "8"}, save: s_text}
- http: {as: loopback, POST: /v1/videos, json: {prompt: "waves", seconds: 8}, save: s_number}
```
**Observed:** `t2v` is 200 with the Video object: `object` `video`, `status` `queued`, `progress` 0, `id` equal to the job ID, `turbollm.jobs_ahead` equal to the parent's count (2), and it arrived while `record` reads `queued` and test-backend had received nothing for it (MGAP-C-040.1). `i2v`'s job is of mode image to video and test-backend's input image is byte-identical to `input-4x4.png` (MGAP-C-040.2). `t2v`'s job is of mode text to video (MGAP-C-040.3). `s_text` and `s_number` each give a job of length 8 (MGAP-C-040.4). `t2v` and `i2v`, made while another video renders, each arrive within one second of their request (MGAP-C-040.6). Model: `mgap_request/rq-037` to `rq-041`, `rq-045`, `mgap_video_status/vs-001`.

### contract:mgap-video-status
**Criteria:** MGAP-C-041.1, MGAP-C-041.2, MGAP-C-041.3, MGAP-C-041.4, MGAP-C-041.6, MGAP-C-041.7
**Preconditions:** api-daemon; test-backend scripted per video; the http client polls `GET /v1/videos/{id}` every 200 ms.
**Steps:**
```yaml
- run: rendering
  do: ["video V1 reports step 12 of 30 (parent percent 40.0), then a second sampling pass whose percent restarts lower", {poll: V1, until: completed}]
- run: queued
  do: ["one job running, one queued, then video V2", {http: {GET: /v1/videos/V2}}]
- run: failed
  do: ["video V3 fails backend_failed with reason 'KSampler: out of memory'", {http: {GET: /v1/videos/V3}}]
- run: cancelled
  do: ["video V4 queued", {contract: {call: cancel, job: V4}}, {http: {GET: /v1/videos/V4}}]
```
**Observed:** while V1 renders it reads `in_progress` with `progress` equal to the parent percent rounded down, `turbollm.stage` `rendering`, `turbollm.step` and `turbollm.total` equal to the parent's (MGAP-C-041.1); V2 reads `queued` with `turbollm.jobs_ahead` 2 (MGAP-C-041.2); V1 done reads `completed`, `progress` 100, `completed_at` set, and `seconds` and `size` equal to the resolved parameters (MGAP-C-041.3); V3 reads `failed` with `error.code` `backend_failed` and the parent reason as `error.message` (MGAP-C-041.4); V4 reads `failed` with `error.code` `cancelled` and `${string:mgap.error.cancelled}` (MGAP-C-041.6); across every poll of V1, including the second pass, `progress` never decreases (MGAP-C-041.7). Model: `mgap_video_status/vs-002` to `vs-004`, `vs-006`, `vs-007`.

### flow:mgap-video-restart
**Criteria:** MGAP-C-041.5
**Preconditions:** daemon with comfy-stub; video V rendering.
**Steps:**
```yaml
- restart: {daemon: hard-kill}
- http: {as: loopback, GET: /v1/videos/V, save: after}
```
**Observed:** `after` reads `status` `failed`, `error.code` `interrupted` and `error.message` `${string:mgen.state.interrupted}`; a second run with the real stop gives the same answer. Model: `mgap_video_status/vs-005`.

### contract:mgap-video-content
**Criteria:** MGAP-C-042.1, MGAP-C-042.2, MGAP-C-042.3
**Preconditions:** api-daemon; test-backend writes `fixtures/video-with-metadata.mp4` for video C; video P rendering and held.
**Steps:**
```yaml
- http: {as: loopback, GET: /v1/videos/C/content, save: whole}
- forEach: {case: "every case of vectors/mgap_byte_range.json"}
  do:
    - http: {as: loopback, GET: /v1/videos/C/content, headers: {Range: $case.input.range}}
- http: {as: loopback, GET: /v1/videos/P/content, save: pending}
```
**Observed:** `whole` is 200 with content type `video/mp4`, a content length of 16707 and bytes identical to the fixture and to the stored item, `udta` metadata included (MGAP-C-042.1). Each range case answers the case's status; a 206 carries exactly bytes `first` to `last` of the fixture and a matching `Content-Range` (MGAP-C-042.2). `pending` is 409 with code `video_not_ready` and `${string:mgap.error.video_not_ready}` naming P and `in_progress` (MGAP-C-042.3). Model: `mgap_byte_range/br-001` to `br-007`.

### contract:mgap-video-list
**Criteria:** MGAP-C-043.1, MGAP-C-043.2, MGAP-C-043.3, MGAP-C-043.4
**Preconditions:** api-daemon; 45 API videos created one after another (and, for the limit case, 120); three jobs made from chat through the contract client.
**Steps:**
```yaml
- http: {as: loopback, GET: /v1/videos, save: page1}
- http: {as: loopback, GET: "/v1/videos?after=${page1.last_id}", save: page2}
- http: {as: loopback, GET: "/v1/videos?after=${page2.last_id}", save: page3}
- http: {as: loopback, GET: "/v1/videos?limit=500", save: big}
```
**Observed:** `page1` holds 20 Video objects newest first with `has_more` true and `object` `list` (MGAP-C-043.1); `page2` holds the next 20 and the union of the pages is all 45 with no repeat and no gap (MGAP-C-043.2); `big` holds at most `value:mgap.videos.list.max_limit` items (MGAP-C-043.3); no page holds a chat job's ID (MGAP-C-043.4). Model: `mgap_video_list/vl-001` to `vl-008`, `vl-011`.

### contract:mgap-video-delete
**Criteria:** MGAP-C-044.1, MGAP-C-044.2, MGAP-C-044.3, MGAP-C-044.4
**Preconditions:** api-daemon; test-backend holding renders; videos Q (queued), R (rendering) with job N queued behind it, and D (completed).
**Steps:**
```yaml
- http: {as: loopback, DELETE: /v1/videos/Q, save: del_q}
- http: {as: loopback, DELETE: /v1/videos/R, save: del_r}
- http: {as: loopback, DELETE: /v1/videos/D, save: del_d}
- contract: {call: media_list, save: listing}
- http: {as: loopback, GET: /v1/videos/D/content, save: content_d}
- http: {as: loopback, DELETE: /v1/videos/D, save: again}
```
**Observed:** every delete answer is `{id, object: video.deleted, deleted: true}`. Q left the queue and its job reads cancelled (MGAP-C-044.1). test-backend recorded one interrupt for R and job N started next (MGAP-C-044.2). D's media item is absent from `listing` and from `GET /v1/videos`, the storage probe finds no file for it, and `content_d` is 404 (MGAP-C-044.3). `again` is 404 with code `not_found`, and the queue, the media list and the storage probe read the same before and after it (MGAP-C-044.4). Retrieve and content of Q and R also answer 404.

### contract:mgap-video-without-client
**Criteria:** MGAP-C-045.1
**Preconditions:** api-daemon; test-backend renders each video for 10 s.
**Steps:**
```yaml
- http: {as: loopback, POST: /v1/videos, json: {prompt: "waves"}, save: v, then: "close every connection of this client"}
- wait: {seconds: 20}
- http: {as: loopback, GET: /v1/videos/$v.id, fresh_connection: true, save: later}
```
**Observed:** `later` reads `completed` and the job's media item exists; test-backend received no interrupt for it.

### contract:mgap-video-visibility
**Criteria:** MGAP-C-046.1, MGAP-C-046.2, MGAP-C-046.3, MGAP-C-046.4
**Preconditions:** api-daemon; remote credentials A and B with `media:generate`; an ungranted key; video VA created by A and still rendering; job CH made from chat.
**Steps:**
```yaml
- http: {as: loopback, GET: /v1/videos/job_does_not_exist, save: unknown}
- http: {as: loopback, GET: /v1/videos/CH, save: chat_job}
- http: {as: remote:B, GET: /v1/videos/VA, save: b_read}
- http: {as: remote:B, DELETE: /v1/videos/VA, save: b_delete}
- http: {as: remote:B, GET: /v1/videos, save: b_list}
- http: {as: ungranted, GET: /v1/videos/VA, save: owner_read}
```
**Observed:** `unknown` is 404 with code `not_found` and `${string:mgap.error.not_found}` (MGAP-C-046.1); `chat_job` is 404 with the same body shape (MGAP-C-046.2); `b_read` and `b_delete` are 404 with code `not_found`, byte-identical in shape to `unknown`, `b_list` omits VA, and VA keeps rendering to done (MGAP-C-046.3); `owner_read` is 200 with VA's Video object (MGAP-C-046.4). Model: `mgap_video_list/vl-009`, `vl-010`, `mgap_error_map/em-011`.

### contract:mgap-idempotency-key
**Criteria:** MGAP-C-050.1, MGAP-C-050.2, MGAP-C-050.3
**Preconditions:** api-daemon; test-backend holding video renders; remote credentials A and B with `media:generate`.
**Steps:**
```yaml
- contract: {call: queue_snapshot, save: before}
- http: {as: remote:A, POST: /v1/videos, json: {prompt: "waves"}, headers: {Idempotency-Key: v-1}, save: first}
- http: {as: remote:A, POST: /v1/videos, json: {prompt: "waves"}, headers: {Idempotency-Key: v-1}, save: second}
- concurrently: {times: 5, do: {http: {as: remote:A, POST: /v1/videos, json: {prompt: "race"}, headers: {Idempotency-Key: v-2}}}}
- http: {as: remote:A, POST: /v1/images/generations, json: {prompt: "fox"}, headers: {Idempotency-Key: i-1}, save: image_done}
- http: {as: remote:A, POST: /v1/images/generations, json: {prompt: "fox"}, headers: {Idempotency-Key: i-1}, save: image_again}
- http: {as: remote:B, POST: /v1/videos, json: {prompt: "waves"}, headers: {Idempotency-Key: v-1}, save: other}
```
**Observed:** `first` and `second` carry the same `id` and the queue grew by one for them; the five concurrent creates answer one `id` and add one job (MGAP-C-050.1). `image_again` is 200 with the same `turbollm.media_ids` as `image_done`, and no job was created for it (MGAP-C-050.2). `other` carries a new `id` (MGAP-C-050.3). Model: `mgap_reattach/ra-015`, `ra-016`.

### contract:mgap-error-statuses
**Criteria:** MGAP-C-060.1, MGAP-C-060.2, MGAP-C-060.4, MGAP-C-060.5
**Preconditions:** api-daemon; runs as listed; the sdk client used for the 429 and 503 cases besides the http client.
**Steps:**
```yaml
- run: full
  do: ["test-backend holding; fill the queue to value:mgen.queue.max_jobs", {http: {POST: /v1/images/generations, save: full}}, {contract: {call: queue_snapshot}}]
- run: unreachable
  do: ["ComfyUI backend with an address on another machine that accepts no connection", {http: {POST: /v1/images/generations, save: unreachable}}]
- run: too_large
  do: [{http: {POST: /v1/images/edits, multipart: {prompt: "night", image: "a PNG one byte over the gateway body cap"}, save: too_large}}]
- run: every_error
  do: ["every refused case of this file's methods, and every row of vectors/mgap_error_map.json that a request can reach"]
```
**Observed:** `full` is 429 with type `rate_limit_error`, code `queue_full` and `${string:mgen.error.queue_full}`, the queue length is unchanged, and the OpenAI client raises its rate-limit error (MGAP-C-060.1). `unreachable` is 503 with code `backend_unreachable` and the OpenAI client raises its server error (MGAP-C-060.2). `too_large` is 413 with code `request_too_large` and the gateway's existing body, and test-backend received nothing (MGAP-C-060.4). Every 4xx and 5xx body of these endpoints other than the existing 401, 403 and 413 bodies has `error.message`, `error.type` and `error.code`, each equal to its `mgap_error_map` row (MGAP-C-060.5). Model: `mgap_error_map/em-001` to `em-025`.

### contract:mgap-access
**Criteria:** MGAP-C-070.1, MGAP-C-070.2, MGAP-C-070.3, MGAP-C-070.4, MGAP-C-070.5
**Preconditions:** api-daemon with LAN access on; credentials: `nokey`; remote U with only `models:use`; remote G with only `media:generate`; chat-model M loaded with shares GPU on.
**Steps:**
```yaml
- forEach: {route: "every media route of vectors/mgap_route.json"}
  do:
    - http: {as: nokey, via: lan, route: $route}
    - http: {as: remote:U, via: lan, route: $route}
- http: {as: remote:G, via: lan, POST: /v1/videos, json: {prompt: "waves"}, save: v}
- http: {as: remote:G, via: lan, GET: /v1/videos/$v.id}
- http: {as: remote:G, via: lan, GET: /v1/videos/$v.id/content, after: completed}
- http: {as: remote:G, via: lan, DELETE: /v1/videos/$v.id}
- http: {as: remote:G, via: lan, POST: /v1/images/generations, json: {prompt: "fox"}, save: img}
- wait: {until: "engine reports M loaded"}
```
**Observed:** every `nokey` answer is 401 with the existing body and no job is created (MGAP-C-070.1). `remote:U` on `POST /v1/images/generations` is 403 with the existing body whose `capability` is `media:generate`, and no job is created (MGAP-C-070.2); on `GET /v1/videos/{id}/content` it is 403 (MGAP-C-070.4). `remote:G`'s create, retrieve, content download, delete and image request all succeed (MGAP-C-070.3). `img` swapped M out (the engine log shows its unload) although G holds no `models:load`, was answered 200, and after the queue drained M is loaded again with its options (MGAP-C-070.5). Model: `mgap_route/rt-001` to `rt-007`, `mgap_error_map/em-009`, `em-010`.

### contract:mgap-link-facade
**Criteria:** MGAP-C-070.6
**Preconditions:** api-daemon with Turbo Link on; link token L with the full preset grant (which holds `media:generate`).
**Steps:**
```yaml
- forEach: {path: [/api/link/v1/images/generations, /api/link/v1/images/edits, /api/link/v1/videos]}
  do:
    - http: {as: link:L, POST: $path, json: {prompt: "fox"}}
```
**Observed:** each answer is 404, no job is created, and test-backend received nothing. Control: `POST /api/link/v1/chat/completions` with the same token answers through the façade as today. Model: `mgap_route/rt-018`.

### contract:mgap-held-text
**Criteria:** MGAP-C-080.1, MGAP-C-080.3, MGAP-C-080.5, MGAP-C-080.6, MGAP-C-080.8, MGAP-C-080.9, MGAP-C-080.11
**Preconditions:** api-daemon; chat-model M (with an embedding model in its pool where the run needs embeddings) and a second local model X; engine probe; the load of M delayed by 10 s; link-pair host online with model Y for the linked case. Run in both swap modes, except where a step names one.
**Steps:**
```yaml
- http: {as: loopback, POST: /v1/chat/completions, json: {model: M, messages: [hi]}, save: chat}
- http: {as: loopback, POST: /v1/chat/completions, json: {model: M, messages: [hi]}, save: dropped, abort_after: "5 s"}
- http: {as: loopback, POST: /v1/messages, json: {model: M, max_tokens: 16, messages: [hi]}, save: messages}
- http: {as: loopback, POST: /v1/embeddings, json: {model: E, input: "hi"}, save: embeddings}
- http: {as: "remote:N[models:use]", via: lan, POST: /v1/chat/completions, json: {model: M, messages: [hi]}, save: no_load}
- http: {as: loopback, POST: /v1/chat/completions, json: {model: "H/Y", messages: [hi]}, save: linked, timed: true}
- end_swap: "queue mode: release every job; gate mode: gate_release"
- http: {as: loopback, POST: /v1/chat/completions, json: {model: M, messages: [hi]}, save: in_reload, when: "queue phase reads reloading (queue mode) or the gate's reload of M has started (gate mode)"}
- await: all
```
**Observed:** `chat` is answered 200 after the engine reports M loaded, and no answer, header or byte before it is a 503, `engine_busy` or a "ComfyUI is rendering" refusal (MGAP-C-080.1). `dropped`'s connection closes from the client side; the engine probe never receives it; queue phases, job ends and the reload's timing are the same as in a run without it (MGAP-C-080.3). `messages` is 200 with the Anthropic message after the reload, never a 503 (MGAP-C-080.5). `embeddings` is 200 with the embeddings after the reload (MGAP-C-080.6). `no_load` is held and answered 200 after the reload, not refused as unable to load models (MGAP-C-080.8). `in_reload` is answered 200 once M is loaded, with no error (MGAP-C-080.9). `linked` reaches host H within one second and is answered from there, not held (MGAP-C-080.11). Model: `mgap_held_wire/hw-001`, `hw-003`, `hw-005`, `hw-007`, `hw-008`, `hw-014`, `hw-015`, `hw-017`, `hw-019`, `hw-021`, `hw-022`, `hw-028`, `hw-029`.

### contract:mgap-held-other-model
**Criteria:** MGAP-C-080.12, MGAP-C-080.13, MGAP-C-080.14
**Preconditions:** api-daemon; chat-model M and a second local model X, X not loaded; engine probe; the load of M delayed by 10 s; gate-driver. Each run is made twice, once with auto-swap on and once with it off. A control run per mode repeats the request with no swap in progress and the gate not held, recording how today's rules route X (auto-swap on: X is loaded and answers; auto-swap off: the not-loaded refusal).
**Steps:**
```yaml
- run: queue                                   # MGAP-C-080.12
  do:
    - swap: queue
    - http: {as: loopback, POST: /v1/chat/completions, json: {model: X, messages: [hi]}, save: q_other}
    - http: {as: loopback, POST: /v1/chat/completions, json: {model: X, stream: true, messages: [hi]}, save: q_other_stream, timed: true}
    - wait: "20 s"
    - end_swap: "release every job"
    - await: all
- run: gate                                    # MGAP-C-080.13
  do:
    - swap: gate
    - http: {as: loopback, POST: /v1/chat/completions, json: {model: X, messages: [hi]}, save: g_other}
    - http: {as: loopback, POST: /v1/chat/completions, json: {model: X, stream: true, messages: [hi]}, save: g_other_stream, timed: true}
    - http: {as: loopback, POST: /v1/chat/completions, json: {model: X, messages: [hi]}, save: g_leaver, abort_after: "5 s"}
    - wait: "20 s"
    - gate_release
    - await: all
- run: drain_while_gate_holds                  # MGAP-C-080.14
  do:
    - swap: queue
    - gate_acquire: "a gate-driver hold added while job j1 renders"
    - http: {as: loopback, POST: /v1/chat/completions, json: {model: X, messages: [hi]}, save: d_other}
    - end_swap: "release every job"
    - wait: "until the queue phase reads idle, then 20 s more"
    - gate_release
    - await: all
```
**Observed:** In every run the engine probe and the router record when X is routed and when M's reload starts and ends, and the gate-driver records its release time. Queue run: `q_other` and `q_other_stream` stay open, with no status line, while the queue phase reads running and reloading; `q_other_stream` receives status 200 and event-stream headers within one second and a keep-alive comment at least every `value:mgap.keepalive_s` seconds while held; neither is routed before M's reload has run, M's reload is the first load after the last job ends (X never loads in its place), and each is then answered as the control run answers it (MGAP-C-080.12). Gate run: the queue phase reads idle throughout; `g_other` and `g_other_stream` receive no 503, no "ComfyUI is rendering" text and no byte of a refusal while the gate holds (sampled every second for 20 s), `g_other_stream` is opened within one second with keep-alives as above, and both are routed only after the gate release and M's reload, then answered as the control run; `g_leaver`'s connection closes from the client side, the engine probe never receives it, and the release and M's reload take place as in a run without it (MGAP-C-080.13). Drain run: from j1's end until the gate release the queue phase reads idle and `d_other` stays open with no answer and no refusal for the full 20 s after idle; it is routed only after the gate release and M's reload, then answered as the control run (MGAP-C-080.14). A routing of X while any holder remains, or any 503 to these requests, is a fail. Today's router answers the gate-held 503 (`model-router.ts`), so each run fails against today's code. Model: `mgap_held_wire/hw-031`, `hw-034`, `hw-035`, `hw-036`, `hw-037`.

### contract:mgap-held-streams
**Criteria:** MGAP-C-080.2, MGAP-C-081.1, MGAP-C-081.2, MGAP-C-081.3, MGAP-C-081.4, MGAP-C-081.5
**Preconditions:** api-daemon; chat-model M; engine probe answering streams; the swap lasts 35 s (three keep-alive periods); run in both swap modes. A second run of the opened-stream case uses `GatewayV1Options.gateAcquireTimeoutMs` of 2 s with the engine slot occupied after the reload, so a refusal arises after the stream opened.
**Steps:**
```yaml
- http: {as: loopback, POST: /v1/chat/completions, json: {model: M, stream: true, messages: [hi]}, save: oa_stream, timed: true}
- sdk: {openai: chat.completions.create, stream: true, model: M, save: sdk_stream}
- http: {as: loopback, POST: /v1/messages, json: {model: M, stream: true, max_tokens: 16, messages: [hi]}, save: an_stream, timed: true}
- http: {as: loopback, POST: /v1/chat/completions, json: {model: M, stream: true, messages: [hi]}, save: leaver, abort_after: "15 s"}
- end_swap: "queue mode: release every job; gate mode: gate_release"
- await: all
- no_swap:
    do: [{http: {as: loopback, POST: /v1/chat/completions, json: {model: M, stream: true, messages: [hi]}, save: plain}}]
```
**Observed:** `oa_stream` receives status 200 and `content-type: text/event-stream` within one second of the request (MGAP-C-081.1); while held, the gap between consecutive frames never exceeds `value:mgap.keepalive_s` seconds (MGAP-C-080.2); every held frame is an event-stream comment line, `sdk_stream` yields no chunk and raises nothing for them, and after the reload the same connection carries the engine's chunks ending with `data: [DONE]` (MGAP-C-081.2). `an_stream` receives `message_start` within one second, `ping` events at least every `value:mgap.keepalive_s` seconds while held, then the reply's content events after the reload (MGAP-C-081.3). `leaver` receives no byte after its abort, leaves the wait, and the queue and the reload proceed as in a run without it (MGAP-C-081.4). `plain`, made with no swap in progress and the gate not held, receives no keep-alive before its first chunk, and its frames equal those today's gateway sends (MGAP-C-081.5). In the slot-wait run, the opened stream ends with one in-stream error in the protocol's shape and no `[DONE]`. Model: `mgap_held_wire/hw-002`, `hw-004`, `hw-006`, `hw-016`, `hw-018`, `hw-020`, `hw-030`, `hw-032`, `hw-033`.

### contract:mgap-reload-failed
**Criteria:** MGAP-C-080.4, MGAP-C-082.1, MGAP-C-082.2, MGAP-C-082.3, MGAP-C-082.4, MGAP-C-082.5
**Preconditions:** api-daemon; chat-model M with engine probe set to `reload: fail`; run in both swap modes.
**Steps:**
```yaml
- http: {as: loopback, POST: /v1/chat/completions, json: {model: M, messages: [hi]}, save: oa_plain}
- http: {as: loopback, POST: /v1/chat/completions, json: {model: M, stream: true, messages: [hi]}, save: oa_stream}
- http: {as: loopback, POST: /v1/messages, json: {model: M, max_tokens: 16, messages: [hi]}, save: an_plain}
- http: {as: loopback, POST: /v1/messages, json: {model: M, stream: true, max_tokens: 16, messages: [hi]}, save: an_stream}
- http: {as: loopback, POST: /v1/embeddings, json: {model: M, input: "hi"}, save: embeddings}
- end_swap: "queue mode: release every job; gate mode: gate_release"
- await: all
```
**Observed:** `oa_plain` is 503 with type `model_not_loaded`, code `reload_failed` and `${string:mgen.error.reload_failed}` naming M (MGAP-C-080.4). `oa_stream` receives exactly one `data:` line holding an `error` object with code `reload_failed`, then the stream ends without `[DONE]` (MGAP-C-082.1). `an_plain` is 503 with body `{type: error, error: {type: api_error, message}}` holding `${string:mgen.error.reload_failed}` (MGAP-C-082.2). `an_stream` receives one `error` event holding that envelope, then the stream ends (MGAP-C-082.3). `embeddings` is 503 with code `reload_failed` (MGAP-C-082.4). `oa_plain`, `an_plain` and `embeddings` each carry `x-should-retry: false` (MGAP-C-082.5). Model: `mgap_held_wire/hw-009` to `hw-013`, `hw-023` to `hw-027`, `mgap_error_map/em-026`, `em-027`.

### inspect:mgap-log-privacy
**Criteria:** MGAP-C-090.1, MGAP-C-090.2
**Procedure:** with "Log prompts and responses" on, send an edit with prompt `MGAP-LOG-CANARY-5d1e` and image `input-4x4.png`, and an image request with `response_format` `b64_json`; read every request log entry and the daemon log file. Then turn the setting off and repeat with prompt `MGAP-LOG-CANARY-8b70`.
**Observed:** with the setting on, the edit's request log entry holds the first canary and, in place of the file part and each `b64_json` value, a byte size; no log holds the base64 text of `input-4x4.png` or of the output, nor their raw bytes, searched by their exact content (MGAP-C-090.1). With the setting off, no log holds the second canary (MGAP-C-090.2). The first canary appearing with the setting on proves the search can find a prompt.

### contract:mgap-request-summary-line
**Criteria:** MGAP-C-091.1, MGAP-C-091.2
**Preconditions:** api-daemon; request-log reader; remote credential R with `media:generate`.
**Steps:**
```yaml
- run: full
  do: ["queue filled to value:mgen.queue.max_jobs", {http: {as: remote:R, POST: /v1/images/generations, json: {prompt: "fox"}}}]
- run: done
  do: [{http: {as: loopback, POST: /v1/images/generations, json: {prompt: "fox"}, save: done, timed: true}}]
```
**Observed:** the 429 request wrote exactly one summary line naming `POST /v1/images/generations`, 429, `queue_full` and caller kind remote credential (MGAP-C-091.1). The done request wrote exactly one summary line with its job ID, caller kind loopback and a duration within 100 ms of the client-measured time (MGAP-C-091.2).

### flow:mgap-android-not-served
**Criteria:** MGAP-A-001.2, MGAP-A-001.3, MGAP-A-001.4, MGAP-A-001.5
**Preconditions:** phone paired with host H over link-pair, its forwarding backend ready; H's queue idle, and H's queue snapshot and request log read before; the phone's engine wrapped by engine probe and its model router's calls recorded; two runs: `loaded` (a chat model loaded on the phone) and `empty` (none).
**Steps:**
```yaml
- forEach: {server: [phone daemon, phone on-device SDK server]}
  do:
    - http: {on: phone, server: $server, POST: /v1/images/generations, json: {prompt: "fox"}, save: gen}
    - http: {on: phone, server: $server, POST: /v1/images/edits, multipart: {image: input-4x4.png, prompt: "fox"}, save: edit}
    - http: {on: phone, server: $server, GET: /v1/videos, save: list}
    - http: {on: phone, server: $server, DELETE: /v1/videos/video_abc, save: delete}
    - http: {on: phone, server: $server, PUT: /v1/images/generations/, save: other_method}
- contract: {on: phone, call: job_list, save: phone_jobs}
- contract: {on: H, call: queue_snapshot, save: after}
```
**Observed:** In the `empty` run, the daemon's `gen` is 404 with type `invalid_request_error`, code `not_found` and `${string:mgap.error.no_endpoint}` filled with its method and path, never 503 `model_not_loaded` (MGAP-A-001.2; today's daemon answers 503 here, so this fails against today's code). In the `loaded` run, the daemon's `edit`, `list` and `delete` are each 404 with code `not_found`, and the engine probe on the phone records no request in that run (MGAP-A-001.3; today's daemon relays these to the engine). The SDK server's `gen` and `list` are 404 with type `invalid_request_error`, code `not_found` and `${string:mgap.error.no_endpoint}` in both runs (MGAP-A-001.4). Every other answer of both servers in both runs, `other_method` included, is that same 404, never 405, and the phone's model router records no call for any of them. After each run `phone_jobs` is empty, `after` equals H's snapshot before, and H's request log holds no entry from the phone (MGAP-A-001.5). Model: `mgap_route/rt-019` to `rt-027`.
