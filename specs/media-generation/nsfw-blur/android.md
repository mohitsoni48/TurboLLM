# Media generation · NSFW blur · android

How the blur maps onto the Android app. The app shows its own on-device daemon's web UI in a full-screen app view; the phone has no ComfyUI, so its media items are made and judged on the linked desktop media host (MGNB-C-011). The phone runs no classifier; with its setting on it asks the media host to judge its items (MGNB-C-011) and shows the host's classifier state read-only (MGNB-C-012). The activity is not recreated by rotation, folding or a dark mode switch (its manifest declares these configuration changes).

Scope: which setting governs blur in the app; how long a reveal lasts on the phone; the phone's Settings showing the media host's classifier state read-only.

Not in scope: running a classifier on the phone; changing the media host's setting or classifier from the phone; blurring in system surfaces outside the app (the foreground service notification shows no media); saving files to the device (media-generation/gallery).

Owns: nothing beyond the requirements below.

Approved by: (pending owner review)

- **MGNB-A-001** The phone's own setting governs the app, and a reveal lasts for the app's process. Given the app with the phone daemon's `string:mgnb.settings.blur` on, When a forwarded item the media host judged `flagged` is shown, Then it is blurred in the app whatever the desktop's own setting is; a reveal lasts until the app process ends and survives rotation, folding and switching to another app and back.
  - **MGNB-A-001.1** `MGNB-C-106` With the phone's setting on and the desktop's off, a flagged forwarded item is blurred in the app and unblurred in the desktop browser.
  - **MGNB-A-001.2** `MGNB-C-103` An item revealed in the app stays revealed after the phone is rotated and after the user switches to another app and returns.
  - **MGNB-A-001.3** `MGNB-C-103` After the app process is ended and the app is opened again, a previously revealed item is blurred.
- **MGNB-A-002** The phone shows its media host's classifier state read-only and judges nothing itself. Owner decision: the phone shows the media host's classifier state, read-only. Because the phone always forwards (MGEN-C-005), its Settings > Media generation always takes the forwarding-device form of MGNB-C-012. Given Settings > Media generation on the phone, When it is opened, Then it shows `string:mgnb.settings.blur` with `string:mgnb.settings.blur_help_forwarded` and `string:mgnb.settings.classifier_state_host` naming the media host's machine with the host's state, or `string:mgnb.state.unreachable`, with no control that changes the host's state, and the phone daemon never loads a classifier.
  - **MGNB-A-002.1** `MGNB-C-105` Settings > Media generation on the phone shows the blur switch and no state of a classifier on the phone, and the phone daemon loads no classifier while forwarded items are judged.
  - **MGNB-A-002.2** `MGNB-C-106` With the phone's setting on and the media host judging the phone's backlog, the phone reads `string:mgnb.settings.classifier_state_host` naming the host's machine with `string:mgnb.state.checking` and a whole-number count, and offers no control that changes it.
  - **MGNB-A-002.3** `MGNB-C-106` With the media host unreachable, the phone reads `string:mgnb.state.unreachable` naming the host's machine.
