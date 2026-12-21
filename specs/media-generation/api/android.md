# Media generation API · android

How the OpenAI-compatible media endpoints map onto the Android app. The phone runs its own on-device server for apps on the phone, and has no ComfyUI; its media generation goes through the parent's forwarding backend to a linked desktop TurboLLM, which is the media host. External tools that want these endpoints call the desktop TurboLLM directly, over LAN or remote access, where `common.md` applies in full.

Scope: whether the phone's on-device server answers the media endpoints. The held-request rules for `/v1` text requests (MGAP-C-080, MGAP-C-081, MGAP-C-082) never arise on the phone, because its forwarding backend never swaps its chat model out (MGEN-C-032); they need no mapping here.

Not in scope: how the Android app itself asks for media (media-generation/chat, through the unified chat API); the forwarding backend (parent media-generation).

Owns: nothing beyond the requirement below.

Approved by: (pending owner review)

- **MGAP-A-001** Overrides: MGAP-C-001. The phone's on-device server does not serve the media endpoints in this version. Assumption: the owner kept the OpenAI-compatible endpoints for external tools, which reach the desktop media host; forwarding them from the phone is left for a later version. Given the phone's on-device server, When a client on the phone calls `POST /v1/images/generations`, `POST /v1/images/edits` or any `/v1/videos` route, Then it answers as it answers any path it does not serve today (404 with code `not_found` in the OpenAI error envelope), and no job is created on the phone or on the media host.
  - **MGAP-A-001.1** `MGAP-C-101` `POST /v1/images/generations` to the phone's on-device server answers 404 with code `not_found`, and the media host's queue is unchanged.
