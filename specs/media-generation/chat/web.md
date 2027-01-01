# Media generation · chat · web

How the chat side of media generation maps onto the browser: the desktop web UI served by the local daemon, and the same UI opened from another device over remote or LAN access. All behaviour is in `common.md`; this file only adds what is specific to a browser. A desktop daemon uses the ComfyUI backend only (MGEN-W-001), so the setup card's settings link is the ComfyUI one.

Scope: a hidden or disconnected tab with running cards; dropping or pasting an image as the panel's input; the remote or LAN browser.

Not in scope: downloads and opening results full size (media-generation/gallery); browser notifications when a render finishes; any difference between desktop and remote browsers beyond the parent's credential rules (there is none).

Owns: nothing beyond the requirements below.

Approved by: (pending owner review)

- **MGCH-W-001** A hidden or disconnected tab catches its cards up. Given a chat with running cards, When the tab is hidden or its connection to the daemon drops and then returns, Then every card shows its job's current state from the status read at once, including a result or failure reached meanwhile, without a page reload, and a waiting message shows the current count.
  - **MGCH-W-001.1** `MGCH-C-104` A tab whose connection drops mid-render and returns after the job finished shows the result in the card without a page reload.
  - **MGCH-W-001.2** `MGCH-C-106` A tab hidden while a message waits shows the current waiting count as soon as it is visible again.
- **MGCH-W-002** An image can be dropped or pasted into the panel. Assumption. Given the panel is open, When the user drops an image file on it or pastes an image, Then that image becomes the input image, subject to the parent's input checks; a second image replaces the first.
  - **MGCH-W-002.1** `MGCH-C-107` Dropping a PNG on the open panel sets it as the input image, and Generate submits an image to image job in Image mode.
  - **MGCH-W-002.2** `MGCH-C-107` Pasting a second image replaces the first as the input image.
- **MGCH-W-003** A remote or LAN browser gets the same cards and results. Given a browser connected through remote or LAN access with a credential holding `media:generate`, When it uses the commands, the panel or a card, Then it gets the same parts, stages, previews, Cancel, Retry and results as a local browser, and makes no request to the ComfyUI address (MGEN-W-003).
  - **MGCH-W-003.1** `MGCH-C-104` A remote browser shows rendering steps and live previews on a card, and its Cancel ends the job cancelled.
  - **MGCH-W-003.2** `MGCH-C-103` A remote browser with a credential lacking `media:generate` is refused `/image` with `string:mgen.error.permission_denied`, and the composer keeps its text.
