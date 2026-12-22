# Media generation API · common

External tools that already speak OpenAI's image and video APIs can point at TurboLLM and have their pictures and clips rendered on the user's own machine. This sub-feature is the OpenAI-compatible surface for that: `POST /v1/images/generations` (text to image) and `POST /v1/images/edits` (image to image) answer when the render is finished, and `/v1/videos` (text to video, image to video) is an asynchronous job the tool creates, polls, downloads and deletes. Every request becomes a job of the parent media-generation feature, so it waits in the same first-in first-out queue as chat, triggers the same GPU swap and is stored in the same media store. This file says how the HTTP requests map onto that contract: request and response shapes, `n`, `response_format`, errors and HTTP statuses, credentials and the `media:generate` capability, what a dropped connection does (a short grace period in which a retry reattaches), and how every `/v1` request behaves on the wire while it is held during a long queue or while the chat model is swapped out: OpenAI chat completions, Anthropic messages and embeddings are held, not refused.

Scope: `POST /v1/images/generations`; `POST /v1/images/edits`; `POST /v1/videos`, `GET /v1/videos`, `GET /v1/videos/{id}`, `GET /v1/videos/{id}/content`, `DELETE /v1/videos/{id}`; mapping of request fields onto a parent job submission; the image and video response shapes and the TurboLLM extension block; `n` limited to 1; `response_format` (`b64_json`, `url`); the error envelope, error codes and HTTP statuses; the `Idempotency-Key` header; credentials and `media:generate` on these routes; the disconnect grace period of image requests and reattaching to a job within it; how image requests are held during a queue or swap; the wire behaviour of `POST /v1/chat/completions`, `POST /v1/messages` and `POST /v1/embeddings` while the chat model is swapped out (held, stream opening, keep-alives, the reload-failed error); logging of these requests.

Not in scope: the unified chat API whose reply carries text, image or video parts, and the model-plus-override decision of which (media-generation/chat); the job, queue, swap, event stream, cancel and media store themselves (parent media-generation, cited); which workflow renders a mode, size presets and per-workflow ranges (media-generation/workflows); browsing, downloading and deleting API images and videos in the Media gallery, where they are labelled API (media-generation/gallery; this file only stores them under origin kind `api`); the NSFW blur, which is a display setting and does not change API bytes (media-generation/nsfw-blur). Also out of this version: `n` above 1; streamed partial images (`stream: true`); masks on edits; more than one input image; video remix (`POST /v1/videos/{id}/remix`); video thumbnails and sprite sheets; fetching a caller-supplied image URL; listing image or video workflows in `GET /v1/models`; signed or expiring media URLs; automatic expiry of API media; serving these endpoints from either server on the phone, the phone's daemon or the on-device SDK server (`android.md`); localised API error text.

Owns: the HTTP contract of the endpoints above (paths, methods, request fields, response bodies, status codes, error codes and the strings below); the API video record (video ID, creating credential identity, deleted marker); the capability mapping of these paths; the disconnect grace period and reattach rule for image requests; all `/v1` wire behaviour while the chat model is swapped out for media generation (OpenAI chat completions, Anthropic messages, embeddings: held, stream opening, keep-alives, reload-failed answers), which the parent leaves to this file (MGEN-C-031, MGEN-C-033, MGEN-C-104). It cites and does not restate: job submit, validation, states and failure categories (MGEN-C-010, MGEN-C-011, MGEN-C-012, MGEN-C-013, MGEN-C-014), the queue and its limit (MGEN-C-020, MGEN-C-022), the queue phase (MGEN-C-021, MGEN-C-105), the swap and the engine-level model wait (MGEN-C-030, MGEN-C-031, MGEN-C-033, MGEN-C-104), the job event stream and status read (MGEN-C-040, MGEN-C-041), cancel (MGEN-C-043, MGEN-C-044), the media store and its single per-file limit `value:mgen.media.max_bytes` (MGEN-C-050, MGEN-C-051, MGEN-C-053, MGEN-C-054, MGEN-C-056), recovery (MGEN-C-060), the `media:generate` capability (MGEN-C-070, MGEN-C-111), the existing `/v1` gateway (its single `/v1` dispatcher, request-body cap, cross-origin policy, request log and the "Log prompts and responses" setting), and the existing credential middleware.

Approved by: (pending owner review)

Platforms in scope: web (the desktop daemon that serves the web UI and remote or LAN access; no browser-specific additions, so there is no `web.md`) and Android (`android.md`).

## Terms

- **API job**: a parent job whose origin kind is `api`, created by one of the endpoints here.
- **Image request**: a call to `POST /v1/images/generations` or `POST /v1/images/edits`. It is synchronous: the HTTP answer is sent when its job ends.
- **Video**: an API job of mode text to video or image to video, addressed by its video ID, which equals the parent job ID.
- **Held**: an HTTP request that is open and has not been answered because its job, or the chat model it needs, is still waiting.
- **Swapped out**: the parent queue phase is `running` or `reloading` with the chat model unloaded for media generation, or the ComfyUI gate node holds the GPU while the queue phase is idle (a gate-only hold, for a render started directly in ComfyUI or one still running after the queue drained); in every case the gate's load block is in place (MGEN-C-021, MGEN-C-030, MGEN-C-031, MGEN-C-104).
- **GPU released**: no holder of the GPU remains: the queue holds no hold and the ComfyUI gate node has released, so the gate's load block is lifted (MGEN-C-034, MGEN-C-104).
- **Grace period**: the time after the last open request on a pending image job disconnects during which a retry can reattach to the job.
- **Identical request**: an image request to the same endpoint, from the same caller, whose fields that reach the job (prompt, negative prompt, size, seed, steps, `model`, `n`, and the uploaded image's bytes) are all equal, an absent field matching only an absent field.
- **Caller**: the credential identity of a request: an ungranted key, a remote-access credential, or a loopback request with no key.

## Values

Feature-local values, cited as `value:<key>`. Each marked `Assumption:` was not set by the owner. Parent limits (`value:mgen.*`) apply unchanged.

| Key | Value | Note |
|---|---|---|
| `value:mgap.n.max` | 1 | Assumption: only one output request per call |
| `value:mgap.response_format.default` | `b64_json` | Assumption: self-contained answer, works for remote callers without a second authenticated fetch |
| `value:mgap.videos.list.default_limit` | 20 | Assumption |
| `value:mgap.videos.list.max_limit` | 100 | Assumption: a larger `limit` is lowered to this |
| `value:mgap.idempotency_key.max_chars` | 255 | Assumption |
| `value:mgap.keepalive_s` | 10 | Assumption: seconds between keep-alives on a held streaming text request; the same cadence as the gateway's existing Anthropic `ping` |
| `value:mgap.disconnect_grace_s` | 60 | Assumption (owner decision on the rule, value assumed): seconds a pending image job is kept after its last client disconnects |

## Strings

Cited as `string:<key>`. API error text is sent in English (see `accessibility-and-localization` below). Parent strings (`string:mgen.*`) are used for every parent failure category; these keys cover only refusals that this sub-feature makes itself.

| Key | English |
|---|---|
| `string:mgap.error.unsupported_parameter` | {param} is not supported by TurboLLM's media API. |
| `string:mgap.error.n_unsupported` | Only n=1 is supported. |
| `string:mgap.error.invalid_content_type` | This endpoint needs a {expected} request body. |
| `string:mgap.error.invalid_size` | size must be WIDTHxHEIGHT (for example 1024x768) or auto. |
| `string:mgap.error.invalid_response_format` | response_format must be b64_json or url. |
| `string:mgap.error.not_found` | No video with ID {id}. |
| `string:mgap.error.video_not_ready` | Video {id} is {status}; its content is available once it is completed. |
| `string:mgap.error.cancelled` | The generation was cancelled. |
| `string:mgap.error.method_not_allowed` | {path} does not accept {method}. |
| `string:mgap.error.idempotency_key` | Idempotency-Key must be 1 to {max} printable characters. |
| `string:mgap.error.no_endpoint` | This server has no endpoint {method} {path}. |

## API contract

### Field mapping

Every endpoint turns its request into one parent job submission (MGEN-C-010). Fields are named as OpenAI names them; `negative_prompt`, `seed` and `steps` are TurboLLM extensions that OpenAI client libraries send as extra body fields.

| Request field | Endpoints | Parent submission field | Rule |
|---|---|---|---|
| `prompt` | all create calls | prompt | required; parent limits |
| `negative_prompt` | all create calls | negative prompt | optional |
| `size` | all create calls | width, height | `WIDTHxHEIGHT` or `auto`; absent or `auto` means the workflow's default |
| `seconds` | `POST /v1/videos` | length | number or numeric string; absent means the workflow's default |
| `seed` | all create calls | seed | optional; absent means random |
| `steps` | all create calls | steps | optional |
| `model` | all create calls | workflow ID | Assumption: a value equal to a workflow ID installed for the mode selects it; any other value (for example `dall-e-3`) selects the mode's default workflow and is listed in `ignored_fields` |
| `image` | `POST /v1/images/edits` | input image | required; exactly one file |
| `input_reference` | `POST /v1/videos` | input image | optional; present selects image to video, absent selects text to video |
| `n` | image calls | none | absent or `value:mgap.n.max` |
| `response_format` | image calls | none | `b64_json` or `url`; absent means `value:mgap.response_format.default` |
| `quality`, `style`, `background`, `output_format`, `output_compression`, `moderation`, `user` | image calls | none | accepted, ignored, listed in `ignored_fields` |
| any other unknown field | all create calls | none | accepted, ignored, listed in `ignored_fields` |

### Image answer

```example
{
  "created": 1766300000,
  "data": [ { "b64_json": "iVBORw0..." } ],
  "turbollm": {
    "job_id": "job_8f2c",
    "media_ids": ["med_41aa"],
    "mode": "text_to_image",
    "size": "1024x768",
    "seed": 3141592653,
    "steps": 30,
    "workflow": { "name": "Default text to image", "version": "1" },
    "ignored_fields": ["model", "quality"]
  }
}
```

### Video object

```example
{
  "id": "job_9a01",
  "object": "video",
  "model": "default",
  "status": "in_progress",
  "progress": 42,
  "created_at": 1766300000,
  "completed_at": null,
  "expires_at": null,
  "seconds": "5",
  "size": "832x480",
  "error": null,
  "turbollm": { "mode": "text_to_video", "stage": "rendering", "step": 12, "total": 30, "jobs_ahead": 0, "seed": 7, "media_ids": [], "ignored_fields": [] }
}
```

### Video status

| Parent state | `status` | `error` |
|---|---|---|
| queued | `queued` | null |
| starting, freeing_gpu, rendering, saving | `in_progress` | null |
| done | `completed` | null |
| failed | `failed` | `{ code: <failure category>, message: <reason> }` |
| interrupted | `failed` | `{ code: "interrupted", message: string:mgen.state.interrupted }` |
| cancelled | `failed` | `{ code: "cancelled", message: string:mgap.error.cancelled }` (Assumption: OpenAI's video statuses have no cancelled value) |

### Errors

Every refusal and failure is sent as `{ "error": { "message", "type", "param", "code" } }` with the HTTP status below, except where the existing gateway or credential middleware already answers (marked existing), which keep their current bodies.

| Cause | HTTP | `type` | `code` | `message` |
|---|---|---|---|---|
| parent `invalid_input` | 400 | `invalid_request_error` | `invalid_input` | `string:mgen.error.field_invalid` for every field, `param` the first field by its request name |
| bad `size` | 400 | `invalid_request_error` | `invalid_input` | `string:mgap.error.invalid_size`, `param` `size` |
| bad `response_format` | 400 | `invalid_request_error` | `invalid_input` | `string:mgap.error.invalid_response_format` |
| `n` other than 1 | 400 | `invalid_request_error` | `unsupported_parameter` | `string:mgap.error.n_unsupported`, `param` `n` |
| `stream`, `mask`, a second image, `variant` other than `video` | 400 | `invalid_request_error` | `unsupported_parameter` | `string:mgap.error.unsupported_parameter` |
| wrong body type | 400 | `invalid_request_error` | `invalid_content_type` | `string:mgap.error.invalid_content_type` |
| JSON that is not an object | 400 | existing | `invalid_type` | existing |
| bad `Idempotency-Key` | 400 | `invalid_request_error` | `invalid_input` | `string:mgap.error.idempotency_key` |
| no key from a non-loopback caller | 401 | existing | `unauthorized` | existing |
| parent `permission_denied` (no `media:generate`) | 403 | existing | `forbidden` | existing, naming `media:generate` |
| unknown or not visible video ID | 404 | `invalid_request_error` | `not_found` | `string:mgap.error.not_found` |
| wrong method on a known path | 405 | `invalid_request_error` | `method_not_allowed` | `string:mgap.error.method_not_allowed` |
| image job cancelled by someone else | 409 | `invalid_request_error` | `cancelled` | `string:mgap.error.cancelled` |
| content of a video not completed | 409 | `invalid_request_error` | `video_not_ready` | `string:mgap.error.video_not_ready` |
| body over the gateway cap | 413 | existing | `request_too_large` | existing |
| parent `queue_full` | 429 | `rate_limit_error` | `queue_full` | `string:mgen.error.queue_full` |
| parent `backend_failed`, `output_unsupported`, `output_too_large`, `forward_forbidden` | 502 | `server_error` | the category | the parent reason |
| parent `not_configured`, `backend_start_failed`, `backend_unreachable`, `forward_not_configured`, `forward_unreachable` | 503 | `server_error` | the category | the parent reason; for `not_configured` followed by `string:mgen.setup.open_settings` |
| held OpenAI-protocol request (chat completions, embeddings) whose reload failed | 503 | `model_not_loaded` (the gateway's existing not-loaded type) | `reload_failed` | `string:mgen.error.reload_failed` |
| held `/v1/messages` request whose reload failed | 503 | Anthropic envelope `{ type: "error", error: { type: "api_error", message } }` | none (Anthropic errors carry no code) | `string:mgen.error.reload_failed` |

A reload-failed answer carries `x-should-retry: false`, as the gateway's existing refusals that a retry cannot help do, so a client does not retry it into repeated failing loads. Assumption. On a stream that was already opened, the same error is sent in the stream instead (OpenAI protocol: one `data:` line holding the `error` object above; Anthropic protocol: one `error` event holding the Anthropic envelope), and the stream ends.

## Product requirements

### Endpoints

- **MGAP-C-001** TurboLLM answers the media endpoints itself in every state; they never reach the chat engine. Assumption: unlike the existing speech-to-text endpoints, these paths are not passed on to the engine when media generation is not set up. Given any backend availability, When a client calls `POST /v1/images/generations`, `POST /v1/images/edits` or any `/v1/videos` route, Then TurboLLM answers it, and with no backend configured the answer is HTTP 503 with code `not_configured`, `string:mgen.error.not_configured` and `string:mgen.setup.open_settings`, and no job is created (MGEN-C-002).
  - **MGAP-C-001.1** `MGAP-C-101` With a chat model loaded whose engine also serves an image path, `POST /v1/images/generations` creates a parent job, and the engine receives no request.
  - **MGAP-C-001.2** `MGAP-C-107` With no ComfyUI address set, `POST /v1/images/generations` answers 503 with code `not_configured`, a message holding `string:mgen.error.not_configured` and `string:mgen.setup.open_settings`, and the queue is unchanged.
  - **MGAP-C-001.3** `MGAP-C-101` `GET /v1/images/generations` answers 405 with code `method_not_allowed`.
  - **MGAP-C-001.4** `MGAP-C-101` `POST /v1/videos/{id}/remix` answers 404 with code `not_found`, and no job is created.
  - **MGAP-C-001.5** `MGAP-C-101` With ComfyUI configured on this machine and stopped, an image request is accepted and its job goes through stage starting_backend as in MGEN-C-003.

### Text to image

- **MGAP-C-010** `POST /v1/images/generations` runs one text to image job and answers with its images when it ends. Given a ready backend, When a client posts a JSON object with `prompt`, `size` `768x512` and `seed` 7, Then one parent job of mode text to image is submitted with origin `api`, width 768, height 512 and seed 7, and when it is done the answer is HTTP 200 with `created`, one `data` entry per media item of the job, and the `turbollm` block of the Image answer.
  - **MGAP-C-010.1** `MGAP-C-102` The posted body produces one job of mode text to image, origin kind `api`, width 768, height 512, seed 7, and the caller's credential identity.
  - **MGAP-C-010.2** `MGAP-C-103` The 200 answer has `created` equal to the job's creation time in whole seconds since the epoch and one `data` entry per media item, in the job's order.
  - **MGAP-C-010.3** `MGAP-C-103` Each `b64_json` decodes to bytes identical to the stored media item, including the prompt and workflow metadata ComfyUI embedded.
  - **MGAP-C-010.4** `MGAP-C-103` The `turbollm` block carries the job ID, media IDs, mode, resolved size, seed and steps, the workflow name and version that ran, and `ignored_fields`.
  - **MGAP-C-010.5** `MGAP-C-103` A workflow that writes two images answers with two `data` entries.
- **MGAP-C-011** Request fields map onto the job as the Field mapping table says, and fields TurboLLM does not use are accepted and named. Given a request to any create endpoint, When it carries `negative_prompt`, `seed`, `steps`, `model`, `size` or fields that OpenAI defines but TurboLLM does not use, Then the job is submitted as the table maps them, and every ignored field is listed in `turbollm.ignored_fields`.
  - **MGAP-C-011.1** `MGAP-C-102` `negative_prompt` and `steps` sent as top-level fields reach the job's requested parameters unchanged.
  - **MGAP-C-011.2** `MGAP-C-102` A `model` equal to a workflow ID installed for text to image makes the job run that workflow.
  - **MGAP-C-011.3** `MGAP-C-102` `model` `dall-e-3` runs the mode's default workflow, and `ignored_fields` contains `model`.
  - **MGAP-C-011.4** `MGAP-C-102` `size` absent or `auto` leaves width and height to the workflow, and the answer reports the resolved size.
  - **MGAP-C-011.5** `MGAP-C-102` `size` `large` or `1024*768` is refused with 400, code `invalid_input`, `param` `size`, and no job is created.
  - **MGAP-C-011.6** `MGAP-C-102` `quality`, `style`, `background`, `output_format` and `user` are accepted and listed in `ignored_fields`.
  - **MGAP-C-011.7** `MGAP-C-107` A prompt over `value:mgen.prompt.max_chars` together with steps outside `value:mgen.steps.range` is refused with 400, code `invalid_input`, `param` `prompt`, and a message naming both fields.
- **MGAP-C-012** Only one output is requested per call. Assumption: `n` above 1 is refused rather than run as several jobs. Given an image request, When `n` is absent or `value:mgap.n.max`, Then one job is submitted; When `n` is any other value, Then the answer is 400 with code `unsupported_parameter`, `param` `n` and `string:mgap.error.n_unsupported`, and no job is created.
  - **MGAP-C-012.1** `MGAP-C-102` `n` 1 and an absent `n` each create exactly one job.
  - **MGAP-C-012.2** `MGAP-C-107` `n` 2 is refused with 400, code `unsupported_parameter`, `param` `n`, and the queue is unchanged.
  - **MGAP-C-012.3** `MGAP-C-107` `n` 0 and `n` `"two"` are each refused with 400 and `param` `n`.
- **MGAP-C-013** `response_format` chooses inline bytes or a link to the stored item. Assumption: the default is `value:mgap.response_format.default`; a `url` is served by the parent media read on the origin the request arrived on, needs the same kind of credential as the request, and stays valid until the item is deleted. Given a done image request, When `response_format` is absent or `b64_json`, Then each `data` entry carries `b64_json` only; When it is `url`, Then each entry carries an absolute `url` only; any other value is refused before a job is created.
  - **MGAP-C-013.1** `MGAP-C-103` With no `response_format`, every `data` entry has `b64_json` and no `url`.
  - **MGAP-C-013.2** `MGAP-C-103` With `url`, every `data` entry has an absolute URL on the scheme, host and port the request used, and no `b64_json`.
  - **MGAP-C-013.3** `MGAP-C-108` Fetching a returned `url` with a credential holding `media:generate` returns bytes identical to the media item with an image content type.
  - **MGAP-C-013.4** `MGAP-C-108` Fetching a returned `url` from another machine without a key answers 401.
  - **MGAP-C-013.5** `MGAP-C-103` A returned `url` fetched a week later still returns the item, and after the item is deleted it answers as deleted (MGEN-C-054).
  - **MGAP-C-013.6** `MGAP-C-107` `response_format` `png` is refused with 400, code `invalid_input`, `param` `response_format`, and no job is created.
- **MGAP-C-014** Streamed partial images are not offered. Assumption. Given an image request, When it carries `stream` true or `partial_images` above 0, Then it is refused with 400, code `unsupported_parameter`, naming the field, and no job is created.
  - **MGAP-C-014.1** `MGAP-C-107` `stream` true on `POST /v1/images/generations` is refused with 400, code `unsupported_parameter`, `param` `stream`.

### Image to image

- **MGAP-C-020** `POST /v1/images/edits` runs one image to image job from an uploaded image. Given a ready backend, When a client posts a multipart form with one image file in `image` (or `image[]`) and a `prompt`, Then one job of mode image to image is submitted with that file as its input image, and the answer has the shape and rules of MGAP-C-010 to MGAP-C-013.
  - **MGAP-C-020.1** `MGAP-C-102` A multipart edit with one PNG creates one job of mode image to image whose input image is byte-identical to the upload.
  - **MGAP-C-020.2** `MGAP-C-103` The done edit answers 200 with the Image answer shape and mode `image_to_image`.
  - **MGAP-C-020.3** `MGAP-C-107` An edit with no `image` is refused with 400, code `invalid_input`, `param` `image`.
  - **MGAP-C-020.4** `MGAP-C-107` An `image` whose content is text, or that exceeds `value:mgen.input.max_bytes`, is refused with 400, code `invalid_input`, `param` `image` (MGEN-C-011).
- **MGAP-C-021** Masks and several input images are refused, not ignored. Assumption: the parent's image to image mode takes one image and no mask. Given an edit request, When it carries a `mask` file or more than one image file, Then it is refused with 400, code `unsupported_parameter`, naming `mask` or `image`, and no job is created.
  - **MGAP-C-021.1** `MGAP-C-107` An edit with a `mask` is refused with 400, `param` `mask`.
  - **MGAP-C-021.2** `MGAP-C-107` An edit with two `image[]` files is refused with 400, `param` `image`.
- **MGAP-C-022** Edits take uploaded files only; TurboLLM never fetches an image from a caller-supplied address. Given `POST /v1/images/edits`, When the body is not multipart (for example JSON naming image URLs), Then it is refused with 400, code `invalid_content_type` and `string:mgap.error.invalid_content_type`, and TurboLLM opens no connection to any address in the body.
  - **MGAP-C-022.1** `MGAP-C-102` A JSON edit naming an image URL is refused with 400, code `invalid_content_type`, and no request reaches that URL.
  - **MGAP-C-022.2** `MGAP-C-102` A `POST /v1/images/generations` with a multipart body is refused with 400, code `invalid_content_type`.

### Held image requests

- **MGAP-C-030** An image request stays open until its job ends, however long the queue and the swap take. Given jobs ahead in the queue, a swap of the chat model, or a ComfyUI start, When an image request is made, Then TurboLLM keeps the request open with no time limit of its own and answers it when the job ends; the existing gateway's wait for a free engine slot does not apply, because an image request does not use the chat engine. The answer is sent as soon as the job is done, without waiting for the swapped-out chat model to load again (MGEN-C-030). Guidance: tools should set their own timeout at least as long as the queue they expect; a tool that gives up closes the connection, and its job is cancelled unless it retries within the grace period (MGAP-C-031).
  - **MGAP-C-030.1** `MGAP-C-104` An image request queued behind a job that renders for fifteen minutes is answered 200 with its image after that job, with no 503 and no timeout from TurboLLM.
  - **MGAP-C-030.2** `MGAP-C-104` An image request made while the chat model is unloading is answered 200 after its render, and the request reports no `engine_busy` error.
  - **MGAP-C-030.3** `MGAP-C-104` The image request of the last job of a queue is answered 200 while the queue phase still reads `reloading`, before the swapped-out model has finished loading.
- **MGAP-C-031** A client that disconnects from a pending image request has a grace period to come back before its job is cancelled. Owner decision; Assumption: the period is `value:mgap.disconnect_grace_s`. Given an image request whose job is queued or running, When the client closes the connection before the answer is sent and no other open request waits on the same job, Then the job is kept for `value:mgap.disconnect_grace_s` seconds, keeping its place in the queue and continuing to run; When, within that period, the same caller sends a request with the same `Idempotency-Key` or an identical request, Then that request reattaches to the job and is answered from it as MGAP-C-030 and MGAP-C-032 say, and no job is created; When the period ends with no request attached and the job has not ended, Then the job is cancelled as in MGEN-C-043: a queued job leaves the queue, a running job is interrupted, no media item is kept, and the next job starts. A job that is done keeps its media whether or not anyone reattaches (MGEN-C-044).
  - **MGAP-C-031.1** `MGAP-C-104` Closing the connection while the job is queued, with no retry, leaves the job queued for `value:mgap.disconnect_grace_s` seconds, then ends it cancelled, and every later job's jobs-ahead count drops by one.
  - **MGAP-C-031.2** `MGAP-C-104` Closing the connection while the job renders, with no retry, lets the render continue during the grace period; if the render has not finished when the period ends, the backend render is interrupted, the job ends cancelled, and no media item exists for it.
  - **MGAP-C-031.3** `MGAP-C-104` Closing the connection after the job reached done keeps its media item in the store with origin `api`.
  - **MGAP-C-031.4** `MGAP-C-104` When two open requests wait on one job through the same `Idempotency-Key` and one disconnects, the job continues without a grace period starting, and the other request receives the images.
  - **MGAP-C-031.5** `MGAP-C-109` A retry carrying the same `Idempotency-Key`, sent 30 seconds after the first connection closed while the job renders, reattaches: it is answered 200 with that job's images, and the queue gained no job.
  - **MGAP-C-031.6** `MGAP-C-109` An identical request with no `Idempotency-Key`, from the same caller, sent 30 seconds after the first connection closed, reattaches to the job and gets its images, and no job is created.
  - **MGAP-C-031.7** `MGAP-C-109` An identical request from a different caller during the grace period creates a new job, and the first job is still cancelled when its period ends.
  - **MGAP-C-031.8** `MGAP-C-109` An identical request sent while the first request is still connected creates a second job and does not join the first.
  - **MGAP-C-031.9** `MGAP-C-109` An identical request without a key sent after the grace period ended creates a new job, and the first job reads cancelled.
  - **MGAP-C-031.10** `MGAP-C-109` A request that reattaches within the grace period to a job that ended done in the meantime is answered 200 with that job's images, and its `response_format` is the reattaching request's.
  - **MGAP-C-031.11** `MGAP-C-104` A request that reattached and then disconnects starts a new full grace period.
  - **MGAP-C-031.12** `MGAP-C-104` A request with a different prompt from the same caller during the grace period creates a new job and does not reattach.
- **MGAP-C-032** An image job that ends without images answers with an error. Given an image request, When its job ends failed or cancelled by anyone other than this request's client, Then the answer is the status and code of the Errors table for its category, or 409 with code `cancelled`.
  - **MGAP-C-032.1** `MGAP-C-107` A job that ends `backend_failed` answers 502 with code `backend_failed` and ComfyUI's message in `message`.
  - **MGAP-C-032.2** `MGAP-C-107` A job cancelled from the owner's status or chat view answers its open image request with 409 and code `cancelled`.
  - **MGAP-C-032.3** `MGAP-C-107` A job that ends `output_too_large` answers 502 with code `output_too_large`.

### Videos

- **MGAP-C-040** `POST /v1/videos` creates a video job and answers at once. Given a ready backend, When a client posts `prompt`, optional `seconds`, `size`, `model` and extension fields as JSON or a multipart form, with an optional `input_reference` image file in the multipart form, Then one job is submitted, of mode image to video when `input_reference` is present and text to video otherwise, and the answer is HTTP 200 with the Video object in status `queued`, whose `id` is the job ID, without waiting for the swap or the render.
  - **MGAP-C-040.1** `MGAP-C-105` The answer arrives before the job leaves `queued`, with status `queued`, `progress` 0, `id` equal to the job ID and `turbollm.jobs_ahead` equal to the parent's count.
  - **MGAP-C-040.2** `MGAP-C-102` A multipart create with an `input_reference` PNG creates a job of mode image to video whose input image is that file.
  - **MGAP-C-040.3** `MGAP-C-102` A JSON create with no `input_reference` creates a job of mode text to video.
  - **MGAP-C-040.4** `MGAP-C-102` `seconds` `"8"` and `seconds` 8 each give the job length 8.
  - **MGAP-C-040.5** `MGAP-C-107` `seconds` outside `value:mgen.video.length_s` is refused with 400, code `invalid_input`, `param` `seconds`, and no job is created.
  - **MGAP-C-040.6** `MGAP-C-105` The answer to a create made while another video renders arrives within one second.
- **MGAP-C-041** `GET /v1/videos/{id}` reports the job's current status and progress. Given a video, When a client retrieves it, Then it gets the Video object with `status` and `error` from the Video status table, `progress` the parent's percent as a whole number from 0 to 100, `completed_at` once completed, `seconds` and `size` resolved once known, and `turbollm` carrying stage, step, total and jobs ahead.
  - **MGAP-C-041.1** `MGAP-C-105` A rendering job reads `in_progress` with `progress` equal to the parent percent rounded down, and `turbollm.stage` `rendering` with step and total.
  - **MGAP-C-041.2** `MGAP-C-105` A job behind two others reads `queued` with `turbollm.jobs_ahead` 2.
  - **MGAP-C-041.3** `MGAP-C-105` A done job reads `completed` with `progress` 100, `completed_at` set, and `seconds` and `size` from the resolved parameters.
  - **MGAP-C-041.4** `MGAP-C-105` A job that ended `backend_failed` reads `failed` with `error.code` `backend_failed` and the parent reason.
  - **MGAP-C-041.5** `MGAP-C-105` A job that was rendering when TurboLLM restarted reads `failed` with `error.code` `interrupted` and `string:mgen.state.interrupted`.
  - **MGAP-C-041.6** `MGAP-C-105` A cancelled job reads `failed` with `error.code` `cancelled`.
  - **MGAP-C-041.7** `MGAP-C-105` Successive retrievals of one job never report a lower `progress`.
- **MGAP-C-042** `GET /v1/videos/{id}/content` returns the finished video as produced. Given a completed video, When a client fetches its content, Then it gets the media item's bytes unchanged with its video content type, and byte ranges are honoured so players can seek; a video not yet completed answers 409 with code `video_not_ready`.
  - **MGAP-C-042.1** `MGAP-C-112` The content of a completed video is byte-identical to the stored media item, including embedded metadata, with a video content type.
  - **MGAP-C-042.2** `MGAP-C-112` A request with a byte range answers 206 with exactly the requested bytes.
  - **MGAP-C-042.3** `MGAP-C-107` The content of a video in `in_progress` answers 409 with code `video_not_ready`.
  - **MGAP-C-042.4** `MGAP-C-107` `variant` `thumbnail` answers 400 with code `unsupported_parameter`, `param` `variant`.
- **MGAP-C-043** `GET /v1/videos` lists the caller's videos newest first, a page at a time. Given videos, When a client lists them with optional `limit`, `after` and `order`, Then it gets `{ object: "list", data, first_id, last_id, has_more }` with at most `limit` Video objects (default `value:mgap.videos.list.default_limit`, lowered to `value:mgap.videos.list.max_limit`), continuing after the `after` ID, newest first unless `order` is `asc`.
  - **MGAP-C-043.1** `MGAP-C-105` With 45 videos, a list with no parameters returns 20 newest first with `has_more` true.
  - **MGAP-C-043.2** `MGAP-C-105` A list with `after` set to the previous page's `last_id` returns the next 20 with no repeat and no gap.
  - **MGAP-C-043.3** `MGAP-C-105` `limit` 500 returns at most `value:mgap.videos.list.max_limit` items.
  - **MGAP-C-043.4** `MGAP-C-105` Videos made from chat never appear in the list.
- **MGAP-C-044** `DELETE /v1/videos/{id}` cancels a pending video and deletes it. Given a video, When a client deletes it, Then a queued or running job is cancelled (MGEN-C-043), a completed job's media items are deleted (MGEN-C-054), the answer is `{ id, object: "video.deleted", deleted: true }`, and afterwards retrieve, content and delete of that ID answer 404.
  - **MGAP-C-044.1** `MGAP-C-106` Deleting a queued video removes its job from the queue, and it ends cancelled.
  - **MGAP-C-044.2** `MGAP-C-106` Deleting a rendering video interrupts the backend render, and the next queued job starts.
  - **MGAP-C-044.3** `MGAP-C-106` Deleting a completed video removes its media item from every listing, and its content then answers 404.
  - **MGAP-C-044.4** `MGAP-C-106` A second delete of the same ID answers 404 with code `not_found` and changes nothing.
- **MGAP-C-045** A video job does not depend on its client. Given a created video, When the creating client disconnects, never polls, or polls from another connection, Then the job runs to its end as any parent job does.
  - **MGAP-C-045.1** `MGAP-C-105` A video whose creator closed every connection right after the create reads `completed` when retrieved later.
- **MGAP-C-046** Video IDs are visible only to the callers allowed to see them. Assumption: a remote-access credential sees only videos it created; an ungranted key and a loopback request see every API video; jobs from chat or forwarding are never visible here. Given a video ID, When a caller not allowed to see it retrieves, fetches, lists or deletes it, Then it answers 404 with code `not_found` and nothing changes.
  - **MGAP-C-046.1** `MGAP-C-105` An unknown video ID answers 404 with code `not_found`.
  - **MGAP-C-046.2** `MGAP-C-105` The job ID of a video made from chat answers 404 on retrieve.
  - **MGAP-C-046.3** `MGAP-C-108` A video created by remote credential A answers 404 to remote credential B on retrieve and delete, and the job continues.
  - **MGAP-C-046.4** `MGAP-C-108` The same video reads normally with an ungranted key.

### Retries

- **MGAP-C-050** A retried create with the same `Idempotency-Key` does not make a second job. Given a create request carrying an `Idempotency-Key` header, When the same caller sends the same key again, Then it is answered from the existing job (MGEN-C-012): a video create returns the same Video object, and an image request waits on the same job (including during its grace period, MGAP-C-031) or, if it ended, gets the same answer; a key from another caller is a different request.
  - **MGAP-C-050.1** `MGAP-C-109` Two `POST /v1/videos` with one key return the same `id`, and the queue grows by one.
  - **MGAP-C-050.2** `MGAP-C-109` An image request repeated with the key of a done job answers 200 with the same media IDs and creates no job.
  - **MGAP-C-050.3** `MGAP-C-109` The same key from a different remote credential creates a separate job.
  - **MGAP-C-050.4** `MGAP-C-109` An empty key, or one longer than `value:mgap.idempotency_key.max_chars`, is refused with 400 and `string:mgap.error.idempotency_key`.

### Errors and statuses

- **MGAP-C-060** Every refusal and failure has one HTTP status and one code. Given any request to these endpoints, When it is refused or its job fails, Then the answer has the HTTP status, `type`, `code`, `param` and message of the Errors table, so OpenAI client libraries raise their usual error kinds.
  - **MGAP-C-060.1** `MGAP-C-107` With the queue at `value:mgen.queue.max_jobs`, an image request answers 429 with type `rate_limit_error` and code `queue_full`, and the queue length is unchanged.
  - **MGAP-C-060.2** `MGAP-C-107` With ComfyUI configured on another machine that does not answer, an image request answers 503 with code `backend_unreachable`.
  - **MGAP-C-060.3** `MGAP-C-107` A `POST /v1/images/generations` body that is a JSON array answers 400 with code `invalid_type`.
  - **MGAP-C-060.4** `MGAP-C-107` An edit whose body exceeds the gateway's body cap answers 413 with code `request_too_large` before any job is created.
  - **MGAP-C-060.5** `MGAP-C-107` Every 4xx and 5xx body of these endpoints, other than the existing 401, 403 and 413 bodies, has `error.message`, `error.type` and `error.code`.

### Access

- **MGAP-C-070** These endpoints use the existing credentials and need `media:generate` from a scoped credential. Assumption: `media:generate` alone is enough for these paths, and `models:use` alone is not. Given a request to any endpoint here, When it comes from another machine without a valid key, Then it answers 401 as the gateway does today; When it carries a remote-access credential without `media:generate`, Then it answers 403 naming `media:generate` and nothing changes (MGEN-C-070); an ungranted key and a loopback request are allowed.
  - **MGAP-C-070.1** `MGAP-C-108` A request from another machine with no key answers 401, and no job is created.
  - **MGAP-C-070.2** `MGAP-C-108` A remote credential holding only `models:use` is refused `POST /v1/images/generations` with 403 naming `media:generate`, and no job is created.
  - **MGAP-C-070.3** `MGAP-C-108` A remote credential holding only `media:generate` can create, retrieve, download and delete a video and make an image request.
  - **MGAP-C-070.4** `MGAP-C-108` A remote credential without `media:generate` is refused `GET /v1/videos/{id}/content` with 403.
  - **MGAP-C-070.5** `MGAP-C-108` A remote credential without `models:load` can make an image request that swaps the chat model, and the same model is loaded again after the queue drains (MGEN-C-030).
  - **MGAP-C-070.6** `MGAP-C-101` A Turbo Link token calling the host's link endpoints cannot reach any endpoint here: `/api/link/v1/images/generations` answers 404.

### Text requests held during a swap

The parent says requests that need the chat model are held during a swap, at engine level (MGEN-C-031, MGEN-C-104); this section is how each `/v1` endpoint carries that on the wire. Today the gateway refuses these requests with 503 while ComfyUI holds the GPU ("ComfyUI is rendering ..."); that refusal is replaced by holding.

- **MGAP-C-080** `/v1` requests that need the swapped-out chat model are held instead of refused, and answered normally after the reload. Owner decision. Given the chat model is swapped out, When a request to `POST /v1/chat/completions`, `POST /v1/messages` or `POST /v1/embeddings` needs a local model, Then it is held as MGEN-C-031 says, with no time limit set by this feature, through the queue phases `running` and `reloading`, and is then answered as it would have been had no swap happened; the time held does not count against the gateway's existing wait for a free engine slot. This applies whatever the caller's credential: a credential that may not load models is held for the swapped-out model as any other caller is (the reload runs in the queue's context, MGAP-C-108). A request that names a different local model than the swapped-out one, or any local model during a gate-only hold, is held the same way until the GPU is released (owner decision, MGEN-C-031): the queue phase reading idle is not enough while the ComfyUI gate node still holds the GPU, and such a request never receives the gateway's "ComfyUI is rendering" 503 refusal. Once the GPU is released it is routed by today's rules (auto-swap or not-loaded refusal). Assumption: it does not take the place of the reload of the swapped-out model, which runs first. A request routed to a linked machine (`<machine>/<model>`) touches no local model and is never held.
  - **MGAP-C-080.1** `MGAP-C-110` A non-streaming chat completion made at the start of a fifteen-minute queue answers 200 after the reload, and never 503 `engine_busy` or a "ComfyUI is rendering" refusal.
  - **MGAP-C-080.2** `MGAP-C-110` A streaming chat completion held during a swap receives a keep-alive at least every `value:mgap.keepalive_s` seconds, then its normal stream after the reload (detailed in MGAP-C-081).
  - **MGAP-C-080.3** `MGAP-C-110` A held request whose client disconnects is dropped, and the queue and the reload are unaffected.
  - **MGAP-C-080.4** `MGAP-C-110` When the reload fails, a held non-streaming chat completion answers 503 with type `model_not_loaded`, code `reload_failed` and `string:mgen.error.reload_failed` (detailed in MGAP-C-082).
  - **MGAP-C-080.5** `MGAP-C-110` A non-streaming `POST /v1/messages` made during a swap answers 200 with the Anthropic message after the reload, and never a 503 refusal.
  - **MGAP-C-080.6** `MGAP-C-110` A `POST /v1/embeddings` made during a swap answers 200 with the embeddings after the reload.
  - **MGAP-C-080.7** `MGAP-C-110` A chat completion held for twenty minutes, longer than the gateway's engine-slot wait limit, answers 200 after the reload with no `engine_busy`.
  - **MGAP-C-080.8** `MGAP-C-108` A remote credential without `models:load` asking for the swapped-out model is held and answered 200 after the reload, not refused as unable to load models.
  - **MGAP-C-080.9** `MGAP-C-110` A request still held after the last job ended (queue phase `reloading`) is answered once the model is loaded, with no error.
  - **MGAP-C-080.10** Retired: replaced by MGAP-C-080.12 and MGAP-C-080.13.
  - **MGAP-C-080.11** `MGAP-C-110` A chat completion naming `<machine>/<model>` of an online linked machine during a swap is forwarded at once and not held.
  - **MGAP-C-080.12** `MGAP-C-110` During a queue swap, a chat completion naming a different local model than the swapped-out one stays open while the queue phase reads `running` and `reloading`, is routed by today's rules only after the GPU is released and the swapped-out model's reload has run, and its arrival never takes the place of that reload.
  - **MGAP-C-080.13** `MGAP-C-110` During a gate-only hold (the ComfyUI gate node holds the GPU, queue phase idle), a chat completion naming a local model other than the one the gate unloaded stays open with no 503 and no "ComfyUI is rendering" refusal, and is routed by today's rules once the gate node releases.
  - **MGAP-C-080.14** `MGAP-C-110` When the queue drains while the ComfyUI gate node still holds the GPU, a chat completion naming a different local model that was held during the queue stays open after the queue phase reads idle, and is routed only once the gate node releases.
- **MGAP-C-081** A held streaming request opens its stream at once and is kept alive. Owner decision. Given the chat model is swapped out, When a streaming request (`stream` true) to `POST /v1/chat/completions` or `POST /v1/messages` is held, Then the response status 200 and its event-stream headers are sent at once, the stream receives the protocol's keep-alive at least every `value:mgap.keepalive_s` seconds while held (a comment line for the OpenAI protocol; a `ping` event, after the opening `message_start`, for the Anthropic protocol), and after the reload the normal stream of the reply follows on the same connection. A refusal that arises after the stream opened (for example the engine-slot wait timing out) is sent as an in-stream error in the protocol's shape, and the stream ends. A streaming request that is not held keeps today's behaviour.
  - **MGAP-C-081.1** `MGAP-C-110` A streaming chat completion held during a swap receives status 200 and event-stream headers within one second of the request.
  - **MGAP-C-081.2** `MGAP-C-110` The keep-alives of a held streaming chat completion are comment lines that OpenAI client libraries skip, and after the reload the same stream carries the engine's normal chunks ending with `[DONE]`.
  - **MGAP-C-081.3** `MGAP-C-110` A streaming `POST /v1/messages` held during a swap receives `message_start` within one second, `ping` events at least every `value:mgap.keepalive_s` seconds while held, then the reply's content events after the reload.
  - **MGAP-C-081.4** `MGAP-C-110` A held stream whose client disconnects stops receiving keep-alives, leaves the wait, and the queue and the reload are unaffected.
  - **MGAP-C-081.5** `MGAP-C-110` A streaming chat completion made while no swap is in progress gets no keep-alive before its first chunk and behaves as it does today.
- **MGAP-C-082** A failed reload ends every held request with the reload-failed error. Owner decision. Given requests are held, When the swapped-out model fails to load again (MGEN-C-033), Then each held request ends with `string:mgen.error.reload_failed` naming the model, in the shape the Errors table gives for its protocol: an HTTP 503 answer when no stream was opened, an in-stream error followed by the end of the stream when one was, marked so clients do not retry it.
  - **MGAP-C-082.1** `MGAP-C-110` When the reload fails, a held streaming chat completion receives one `data:` line holding the `error` object with code `reload_failed`, and the stream ends without `[DONE]`.
  - **MGAP-C-082.2** `MGAP-C-110` When the reload fails, a held non-streaming `POST /v1/messages` answers 503 with the Anthropic error envelope, type `api_error`, and `string:mgen.error.reload_failed`.
  - **MGAP-C-082.3** `MGAP-C-110` When the reload fails, a held streaming `POST /v1/messages` receives one `error` event holding the Anthropic error envelope with `string:mgen.error.reload_failed`, and the stream ends.
  - **MGAP-C-082.4** `MGAP-C-110` When the reload fails, a held `POST /v1/embeddings` answers 503 with code `reload_failed`.
  - **MGAP-C-082.5** `MGAP-C-110` Every non-streaming reload-failed answer carries `x-should-retry: false`.

### Privacy and logs

- **MGAP-C-090** Media bytes never enter logs, and prompts enter them only when the user allows it. Given the existing request log and the "Log prompts and responses" setting, When an image or video request is handled, Then no input image, output image or `b64_json` text is written to any log, and prompt text is written only while that setting is on.
  - **MGAP-C-090.1** `MGAP-C-111` With "Log prompts and responses" on, the request log of an edit holds its prompt but no image bytes and no base64 data.
  - **MGAP-C-090.2** `MGAP-C-111` With the setting off, the logs of an image request hold no prompt text.
- **MGAP-C-091** Each media API request is traceable. Given any request here, When it is answered, Then one log line records the endpoint, HTTP status, error code if any, job ID if any, caller kind (loopback, ungranted key, remote credential) and duration.
  - **MGAP-C-091.1** `MGAP-C-111` A 429 image request writes one log line with the endpoint, 429, `queue_full` and the caller kind.
  - **MGAP-C-091.2** `MGAP-C-111` A done image request writes one log line with its job ID and duration.

## Engineering requirements

- **MGAP-C-101** Engineering. Serves: MGAP-C-001, MGAP-C-070. The endpoints are dispatched from the gateway's single `/v1` handler, as the speech-to-text and classification endpoints are, ahead of pass-through to the engine and in every availability state, so the public `/v1` mount and every future mount of that handler agree. Paths match exactly with one trailing slash forgiven; `/v1/videos/{id}` and `/v1/videos/{id}/content` take one path segment as the ID. A known path with another method answers 405; any other path under `/v1/videos/` answers 404. The Turbo Link façade does not dispatch these paths; a linked device reaches media generation only through the parent's forwarding backend (MGEN-C-107).
- **MGAP-C-102** Engineering. Serves: MGAP-C-010, MGAP-C-011, MGAP-C-012, MGAP-C-020, MGAP-C-021, MGAP-C-022, MGAP-C-040. Requests are parsed by endpoint: `/v1/images/generations` takes a JSON object only; `/v1/images/edits` takes a multipart form only; `POST /v1/videos` takes a JSON object or a multipart form. Multipart numeric fields accept numeric strings; `size` matches whole-number width, an `x`, whole-number height, or `auto`. The parsed request is translated by the Field mapping table into one parent job submission with origin kind `api`, origin reference the video ID or request, the caller's credential identity, and the request key from MGAP-C-109; uploaded files are passed as input images and checked by the parent (MGEN-C-113). Every field rule of this file is checked before submission, and parent validation failures are returned all together. No address found in a body is ever contacted.
- **MGAP-C-103** Engineering. Serves: MGAP-C-010, MGAP-C-013, MGAP-C-020. The image answer is built from the done job record and its media items through the parent media read (MGEN-C-056): `created` is the job's creation time in whole seconds; `data` has one entry per media item in the job's order; `b64_json` is the standard base64 of the stored bytes, encoded while writing the answer rather than held in memory, since an item may be as large as `value:mgen.media.max_bytes`; `url` is the parent media read address of the item on the scheme, host and port the request arrived on. The `turbollm` block is filled from the job's resolved parameters, workflow name and version, and its ignored fields joined with the fields this endpoint ignored.
- **MGAP-C-104** Engineering. Serves: MGAP-C-030, MGAP-C-031, MGAP-C-032. An image request waits on its job's end through the parent job event stream or status read, with no timeout of its own and outside the gateway's engine-slot wait, and is answered at the job's end event, which the parent sends before the reload starts (MGEN-C-105). Each pending image job keeps a count of the open requests attached to it. When a request's connection is aborted the count drops; at zero, on a job that has not ended, a grace timer of `value:mgap.disconnect_grace_s` starts and the job is marked as awaiting reattach. A request that attaches (MGAP-C-109) raises the count and stops the timer; a later drop to zero starts a fresh timer. When the timer fires with the count at zero and the job not ended, the job is cancelled through the parent cancel. A cancel that races with done is a no-op (MGEN-C-044), and the stored media remain. Grace timers live in memory only: a restart interrupts every pending job anyway (MGEN-C-060). The daemon's HTTP server applies no idle or response timeout that closes a held image request.
- **MGAP-C-105** Engineering. Serves: MGAP-C-040, MGAP-C-041, MGAP-C-043, MGAP-C-045, MGAP-C-046. A video is the parent job plus an API video record (video ID equal to the job ID, creating credential identity, created time, deleted marker) persisted with the job record. Create answers right after parent submission. Retrieve reads the parent job status (MGEN-C-041) and maps it by the Video status table: `progress` is the parent percent rounded down, 100 when done, and never lower than the last value sent for the ID; `seconds` and `size` come from resolved parameters once known, else from the request; `expires_at` is always null. Lists read API video records newest first by created time then ID, filtered to the caller's visibility (MGAP-C-046), and page by an `after` cursor. A video's job runs independently of any connection.
- **MGAP-C-106** Engineering. Serves: MGAP-C-044. Delete applies, in order: the parent cancel when the job has not ended; the parent media delete for each of its media items; then the deleted marker on the API video record. A record carrying the marker answers 404 to every route. Each step is a no-op when already applied, so a delete interrupted by a restart completes on the next delete call or at daemon start.
- **MGAP-C-107** Engineering. Serves: MGAP-C-001, MGAP-C-011, MGAP-C-012, MGAP-C-013, MGAP-C-014, MGAP-C-020, MGAP-C-021, MGAP-C-032, MGAP-C-040, MGAP-C-042, MGAP-C-060. All errors are produced by one mapping from cause to the Errors table, so the image endpoints and the video endpoints never disagree on a status or code. Parent failure categories are passed through as `code` unchanged with the parent reason as `message`. The existing body-cap, non-object JSON, missing-key and capability refusals are left to the code that already makes them.
- **MGAP-C-108** Engineering. Serves: MGAP-C-013, MGAP-C-046, MGAP-C-070. The credential middleware's capability table maps `/v1/images/generations`, `/v1/images/edits` and every `/v1/videos` path to `media:generate`, ahead of the general `/v1` mapping to `models:use`; the media read address used by `url` keeps the parent's `media:generate` check (MGEN-C-111). The swap and the reload run in the queue's own context, so a request whose credential may not load models never makes the reload fail, and while the model is swapped out such a request waits on the model wait instead of receiving the router's "may not load models" refusal (MGAP-C-080). Video visibility filters API video records by credential identity for remote-access credentials and not for ungranted keys or loopback requests; a hidden record answers exactly as an unknown ID.
- **MGAP-C-109** Engineering. Serves: MGAP-C-031, MGAP-C-050. The `Idempotency-Key` header, 1 to `value:mgap.idempotency_key.max_chars` printable characters, is the parent request key (MGEN-C-103), scoped to the caller's credential identity. A repeat on a job that has not ended attaches the new request to it (it joins the open-request count of MGAP-C-104); a repeat on an ended job answers from the record: the images of a done job, the error of a failed or cancelled one, the Video object of a video. For a request without a key, the endpoint computes a fingerprint over the endpoint, the caller's credential identity, the parsed fields that reach the job (an absent field kept distinct from any value) and a digest of the uploaded image's bytes, and looks it up only among image jobs awaiting reattach or ended within their grace period: a match attaches to that job, otherwise a new job is submitted. Fingerprints are kept in memory with the grace timer and dropped when it ends, so identical requests made while the first is still connected, or after the period, never join a job. The answer to an attached request uses that request's own `response_format`.
- **MGAP-C-110** Engineering. Serves: MGAP-C-080, MGAP-C-081, MGAP-C-082. Where the wait sits, verified against the gateway code: both the OpenAI-protocol `/v1` handler and the `/v1/messages` handler resolve the model through the model router first and only then queue on the engine-slot gate (its acquire has a 600-second limit and answers `engine_busy` or an overloaded error); embeddings do not queue on the slot gate at all. Today, while ComfyUI holds the GPU, the router refuses with 503 rather than waiting, and for `/v1/messages` the router call comes before the stream is opened, while OpenAI-protocol streams open only when the engine answers. So: the parent's model wait (MGEN-C-104) is entered at the router step, before any engine-slot wait, which therefore starts only after the model is loaded again and cannot count held time; the router's ComfyUI refusals for a request that the swap is holding become this wait. A request is held only when the parent reports the chat model swapped out (queue phase `running` or `reloading`, or the gate's load block) and its target is local. Before waiting, a streaming request opens its stream with status 200 (for `/v1/messages` also sending `message_start` naming the requested model), and sends the protocol's keep-alive (OpenAI protocol: an event-stream comment line; Anthropic protocol: the existing `ping` event) at least every `value:mgap.keepalive_s` seconds through the model wait and the engine-slot wait that follows. On a stream opened this way, every later refusal (slot-wait timeout, router refusal, reload failure) is written as one in-stream error in the protocol's shape and the stream ends; the engine's own stream is then relayed on the same connection, without its response headers. A held request whose connection is aborted leaves the wait and changes nothing else. A failed reload ends every held request with `reload_failed` as in the Errors table, with `x-should-retry: false` on non-streaming answers. A request that names a model other than the swapped-out one, or any local model during a gate-only hold, waits on the same load block until it lifts (the GPU released: no queue hold and the gate node released), not merely for the queue phase to read idle, and is then routed normally after the swapped-out model's reload; the router's ComfyUI refusal is never its answer while any holder remains.
- **MGAP-C-111** Engineering. Serves: MGAP-C-090, MGAP-C-091. These endpoints write to the existing request log with request and response bodies reduced to their non-binary fields: file parts, `b64_json` values and media bytes are replaced by their byte size; prompt and negative prompt are kept only while "Log prompts and responses" is on. One summary line per request records endpoint, status, code, job ID, caller kind and duration. Nothing from these endpoints goes to telemetry (MGEN-C-112).
- **MGAP-C-112** Engineering. Serves: MGAP-C-042. Video content, up to `value:mgen.media.max_bytes`, is streamed from the parent media read and never held in memory, with the stored content type, a content length, and single byte-range support (206 with the requested range, 416 for an unsatisfiable range); `variant` absent or `video` is the only accepted variant.

## Design concerns

- `boundaries-and-data-ownership`: applies. This sub-feature owns only the HTTP contract, the API video record and the `/v1` wire behaviour while the chat model is swapped out; jobs, queue, swap, the engine-level model wait and media stay with the parent and are reached through its contract surface (MGAP-C-010, MGAP-C-040, MGAP-C-080, MGAP-C-105, MGAP-C-110). The endpoints never pass through to the chat engine (MGAP-C-001). API images and videos are stored under origin kind `api`; the Media gallery shows them labelled API and owns their browsing and deletion there (media-generation/gallery). They stay until deleted there or, for videos, through `DELETE /v1/videos/{id}` (MGAP-C-013, MGAP-C-044). Assumption: no automatic expiry. The phone's two servers answer the media paths 404 and create no job on the phone or the media host (MGAP-A-001). Requirements: MGAP-C-001, MGAP-C-010, MGAP-C-013, MGAP-C-040, MGAP-C-044, MGAP-C-080, MGAP-A-001.
- `concurrency-and-idempotency`: applies. Parallel requests simply queue FIFO with the parent's limit, answered 429 when full (MGAP-C-060); `Idempotency-Key` makes retries attach to one job (MGAP-C-050); several open requests on one job are counted so one disconnect does not start a grace period while another waits (MGAP-C-031); a retry by key or an identical request from the same caller within the grace period reattaches instead of making a second job, while identical requests made while the first is still connected stay separate jobs (MGAP-C-031, MGAP-C-109); a grace-period cancel racing completion keeps the media (MGAP-C-031); delete is safe to repeat (MGAP-C-044); held text requests leave the wait on disconnect without touching the queue (MGAP-C-080). Requirements: MGAP-C-031, MGAP-C-044, MGAP-C-050, MGAP-C-060, MGAP-C-080.
- `lifecycle-recovery-and-persistence`: applies. Videos and their records survive restarts; a job running at a restart reads `failed` with `interrupted` (MGAP-C-041); a delete interrupted by a restart completes later (MGAP-C-044); a video runs independently of its client (MGAP-C-045). An image request open at a restart, or a job in its grace period, loses its connection and its job is interrupted by the parent (MGEN-C-060); grace timers are not persisted and the caller retries (MGAP-C-104). A failed reload ends every held text request with one defined error (MGAP-C-082). Requirements: MGAP-C-031, MGAP-C-041, MGAP-C-044, MGAP-C-045, MGAP-C-082.
- `network-sync-and-ordering`: applies. Image requests are held with no TurboLLM timeout, and a dropped connection has a grace period to reconnect before its job is cancelled (MGAP-C-030, MGAP-C-031); videos are polled, with progress never going down (MGAP-C-041); lists page by a stable cursor (MGAP-C-043); held streaming text requests open at once and get keep-alives so clients and intermediaries do not close them during a swap (MGAP-C-081); text requests are held rather than refused, and the held time does not count against the engine-slot wait (MGAP-C-080); content supports byte ranges (MGAP-C-042). Requirements: MGAP-C-030, MGAP-C-031, MGAP-C-041, MGAP-C-042, MGAP-C-043, MGAP-C-080, MGAP-C-081.
- `performance-and-scalability`: applies. One output per call (MGAP-C-012); create answers at once without waiting for the swap (MGAP-C-040); an image answer is sent at the job's end without waiting for the reload (MGAP-C-030); lists are paged with a maximum page size (MGAP-C-043); base64 is encoded while writing the answer, and video content up to `value:mgen.media.max_bytes` is streamed with ranges (MGAP-C-010, MGAP-C-042). Request bodies are bounded by the existing gateway cap (MGAP-C-060). Requirements: MGAP-C-010, MGAP-C-012, MGAP-C-030, MGAP-C-040, MGAP-C-042, MGAP-C-043, MGAP-C-060.
- `resource-use`: applies. A client that gives up for good frees the GPU at most `value:mgap.disconnect_grace_s` seconds later, when its job is cancelled (MGAP-C-031); the grace period trades that much GPU time for not losing a render to a brief network drop. Deleted videos free their disk (MGAP-C-044); the swap itself is the parent's (MGEN-C-030). Held text requests hold an open connection and nothing else, with no time limit, by the owner's decision (MGAP-C-080). There is no storage quota. Requirements: MGAP-C-031, MGAP-C-044, MGAP-C-080.
- `privacy-and-security`: applies. Remote callers need a key, and scoped credentials need `media:generate` (MGAP-C-070); a remote credential sees only its own videos (MGAP-C-046); a reattach matches only the same caller's requests, so one caller can never receive another's images by repeating their request (MGAP-C-031); `url` links need a credential and are not signed or public (MGAP-C-013); caller-supplied URLs are never fetched (MGAP-C-022); masks and extra images are refused rather than silently ignored (MGAP-C-021); logs never hold media bytes and hold prompts only when allowed (MGAP-C-090); holding a request for a credential that may not load models never lets it choose what is loaded (MGAP-C-080). By the owner's decision, files are returned as ComfyUI produced them, with the prompt and workflow embedded in their metadata (MGAP-C-010, MGAP-C-042); a tool that shares an output shares its prompt. Requirements: MGAP-C-010, MGAP-C-013, MGAP-C-021, MGAP-C-022, MGAP-C-031, MGAP-C-042, MGAP-C-046, MGAP-C-070, MGAP-C-080, MGAP-C-090.
- `accessibility-and-localization`: does not apply. This sub-feature has no screen: it answers machine clients over HTTP. Error messages are English text from the parent and API string tables and are not localised by the caller's language (Assumption); the readable message is a convenience, and clients act on `code`. Progress and setup for people are shown by the parent's status view, media-generation/chat and media-generation/gallery.
- `observability-and-release`: applies. One log line per request with endpoint, status, code, job ID, caller kind and duration (MGAP-C-091); stable error codes per cause, including `reload_failed` for held text requests (MGAP-C-060, MGAP-C-082). No feature flag: the endpoints answer `not_configured` until a backend is set up (MGAP-C-001), and held text requests change behaviour only while a swap is in progress (MGAP-C-081). Requirements: MGAP-C-001, MGAP-C-060, MGAP-C-082, MGAP-C-091.
