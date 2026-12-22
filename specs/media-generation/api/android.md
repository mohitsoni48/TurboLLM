# Media generation API · android

How the OpenAI-compatible media endpoints map onto the Android app. The phone answers `/v1` requests from two servers: the phone's daemon (the same `/v1` gateway as the desktop, running in the app's foreground service) and the on-device SDK server (the opt-in loopback server of the app's SDK, which serves chat completions and the model list). The phone has no ComfyUI; its media generation goes through the parent's forwarding backend to a linked desktop TurboLLM, which is the media host. External tools that want these endpoints call the desktop TurboLLM directly, over LAN or remote access, where `common.md` applies in full.

Scope: how both phone servers answer the media endpoints. The held-request rules for `/v1` text requests (MGAP-C-080, MGAP-C-081, MGAP-C-082) never arise on the phone, because its forwarding backend never swaps its chat model out (MGEN-C-032); they need no mapping here.

Not in scope: how the Android app itself asks for media (media-generation/chat, through the unified chat API); the forwarding backend (parent media-generation); every other path of the on-device SDK server, whose answers stay as they are.

Owns: nothing beyond the requirements below.

Approved by: (pending owner review)

- **MGAP-A-001** Overrides: MGAP-C-001. Neither server on the phone serves the media endpoints in this version, and both answer them as unknown paths: 404, never 503 `model_not_loaded` (owner decision). Assumption: the owner kept the OpenAI-compatible endpoints for external tools, which reach the desktop media host; forwarding them from the phone is left for a later version. Given the phone's daemon or the on-device SDK server, with or without a chat model loaded, When a client on the phone calls `POST /v1/images/generations`, `POST /v1/images/edits` or any `/v1/videos` path, with any method, Then it answers 404 in the OpenAI error envelope with type `invalid_request_error`, code `not_found` and `string:mgap.error.no_endpoint`, the request never reaches a chat engine or the model router, and no job is created on the phone or on the media host. Assumption: every method gets 404, not 405, because the paths are unknown on the phone; the message is the on-device SDK server's existing unknown-path text, so both servers answer alike.
  - **MGAP-A-001.1** Retired: replaced by MGAP-A-001.2, MGAP-A-001.3, MGAP-A-001.4 and MGAP-A-001.5.
  - **MGAP-A-001.2** `MGAP-A-101` With no chat model loaded on the phone, `POST /v1/images/generations` to the phone's daemon answers 404 with code `not_found` and `string:mgap.error.no_endpoint`, not 503 `model_not_loaded`.
  - **MGAP-A-001.3** `MGAP-A-101` With a chat model loaded on the phone, `POST /v1/images/edits`, `GET /v1/videos` and `DELETE /v1/videos/{id}` to the phone's daemon each answer 404 with code `not_found`, and the phone's engine receives no request.
  - **MGAP-A-001.4** `MGAP-A-101` `POST /v1/images/generations` and `GET /v1/videos` to the on-device SDK server answer 404 with type `invalid_request_error`, code `not_found` and `string:mgap.error.no_endpoint`, with and without a chat model loaded.
  - **MGAP-A-001.5** `MGAP-A-101` After any of these requests to either phone server, no job exists on the phone, and the media host's queue and request log show no submission from the phone.

## Engineering

- **MGAP-A-101** Engineering. Serves: MGAP-A-001. On the phone's daemon, the `/v1` dispatcher matches the media paths of MGAP-C-101 (any method, one trailing slash forgiven, every path under `/v1/videos/`) ahead of model resolution, routing and pass-through to the engine, in every engine and model state, and answers them with the 404 above; it neither submits a parent job nor forwards one over the link. The on-device SDK server registers no route for these paths, so its existing unrouted-call answer (404, code `not_found`, the unknown-path text) applies; a route added there later must keep this answer for the media paths. The desktop daemon keeps MGAP-C-001 and MGAP-C-101 unchanged.
