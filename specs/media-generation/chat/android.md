# Media generation · chat · android

How the chat side of media generation maps onto the Android app. The app shows the daemon's web UI in a full-screen WebView and runs its own daemon on the phone; that daemon serves the unified chat API, and its media jobs go through the forwarding backend to a linked desktop TurboLLM (MGEN-A-001). So the phone's own chat model is never swapped out for generation, and the setup card points at the link settings, not at ComfyUI. The activity handles rotation, folding and dark mode without being recreated (its manifest declares these configuration changes), so the panel and cards need nothing for those cases.

Scope: the setup card on the phone; choosing an input image on the phone from the existing file chooser; Back with the panel open; forwarded cards and results; chat on the phone during a forwarded job.

Not in scope: rendering on the phone; camera capture of an input image (by the owner's decision, a later feature; input images come from the existing file chooser); saving results to the device (media-generation/gallery); system notifications when a render finishes.

Owns: nothing beyond the requirements below.

Approved by: (pending owner review)

- **MGCH-A-001** Overrides: MGCH-C-040, MGCH-C-041. The setup card on the phone is about the link. Given the phone, When a generation is refused or the panel opens with availability `forward_not_configured`, `forward_unreachable` or `forward_forbidden`, Then the setup card shows the parent's forwarding text, `forward_not_configured` offers `string:mgen.setup.open_link_settings`, which opens Settings > Media generation, and no ComfyUI text or link appears.
  - **MGCH-A-001.1** `MGCH-C-105` `/image a fox` on a phone with no link chosen shows the setup card with `string:mgen.setup.forward_not_configured` and `string:mgen.setup.open_link_settings`.
  - **MGCH-A-001.2** `MGCH-C-105` Activating `string:mgen.setup.open_link_settings` on the card opens Settings > Media generation.
  - **MGCH-A-001.3** `MGCH-C-105` With the chosen link offline, the open panel shows `string:mgen.error.forward_unreachable` naming the machine, and Generate is disabled.
- **MGCH-A-002** The input image comes from the existing file chooser. By the owner's decision there is no camera capture in this version. Given the panel or the composer on the phone, When the user activates `string:mgch.panel.input_add`, Then the app's existing file chooser opens with images, and a chosen image becomes the input image.
  - **MGCH-A-002.1** `MGCH-C-107` Activating `string:mgch.panel.input_add` on the phone opens the system chooser limited to images, and a chosen image appears as the input image.
- **MGCH-A-003** Back closes the panel first. Assumption. Given the panel is open, When the user presses Back or uses the back gesture, Then the panel closes, keeping the composer's text, and the chat stays open.
  - **MGCH-A-003.1** `MGCH-C-107` Back with the panel open closes the panel and leaves the chat screen showing.
- **MGCH-A-004** Forwarded cards and results show the link's state. Given a forwarded job, When the link drops, Then the card shows `string:mgen.stage.reconnecting` with the machine's name and then the current state once the link returns; a done result whose media host cannot be reached shows `string:mgen.media.host_unreachable` and loads once the host is back.
  - **MGCH-A-004.1** `MGCH-C-104` Switching from Wi-Fi to mobile data mid-render shows reconnecting on the card, then the current stage.
  - **MGCH-A-004.2** `MGCH-C-104` Reopening a chat with the media host offline shows `string:mgen.media.host_unreachable` in place of the result, and the result once the host is back.
- **MGCH-A-005** Chat on the phone does not wait for the desktop's swap. Given a forwarded job is queued or rendering on the media host, When the user sends a message with output `auto` to the phone's own chat model, Then it is answered at once without `string:mgen.chat.waiting_for_media`.
  - **MGCH-A-005.1** `MGCH-C-106` A message to the phone's own model during a forwarded render is answered without any waiting text.
