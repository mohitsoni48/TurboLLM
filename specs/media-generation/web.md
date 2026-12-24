# Media generation · web

How the media generation parent maps onto the browser: the desktop web UI served by the local daemon, and the same UI opened from another device over remote or LAN access. All behaviour is in `common.md`; this file only adds what is specific to a browser talking to a desktop daemon. The progress card, panel, gallery and their browser behaviour (downloads, drag and drop, inline playback) belong to the sub-features media-generation/chat and media-generation/gallery.

Scope: which backend a desktop daemon offers; a browser tab that is hidden or loses its connection; keeping the browser away from ComfyUI's own address; the status chip in remote and LAN browsers.

Not in scope: anything that differs between desktop and remote browsers beyond the credential rules of MGEN-C-070 (there is no such difference); browser notifications when a render finishes.

Owns: nothing beyond the requirements below.

Approved by: (pending owner review)

- **MGEN-W-001** A desktop daemon offers the ComfyUI backend only. Assumption: forwarding between two desktops is not offered in this version, though the contract allows it. Given Settings > Media generation in a browser served by a desktop daemon, When the user opens `string:mgen.settings.backend`, Then `string:mgen.settings.backend_comfyui` is the only backend and is shown as the read-only backend line of MGEN-C-009, with no control for choosing a backend.
  - **MGEN-W-001.1** Retired: it asked for the only backend to be shown as a selected option, which the owner's revision 45 decision replaces with a read-only line; replaced by MGEN-W-001.2.
  - **MGEN-W-001.2** `MGEN-C-110` Settings > Media generation on a desktop daemon shows `string:mgen.settings.backend_line` naming `string:mgen.settings.backend_comfyui`, and no radio button or other control for choosing a backend.
- **MGEN-W-002** A tab that was hidden or offline catches up at once. Given a job is running and a browser tab is hidden, or its connection to the daemon drops, When the tab becomes visible again or the connection returns, Then it resubscribes and shows the job's current state from the snapshot, including a result or failure reached meanwhile, without a reload of the page.
  - **MGEN-W-002.1** `MGEN-C-105` A tab whose connection drops during a render and returns after the job finished shows the job done with its media item IDs, without a page reload.
- **MGEN-W-003** The browser never talks to ComfyUI directly. Given any browser, local or remote, When it follows a job and reads its previews and media, Then every request goes to the TurboLLM daemon it is connected to, and none goes to the ComfyUI address.
  - **MGEN-W-003.1** `MGEN-C-113` During a job followed from a remote browser, the browser makes no request to the ComfyUI address, and its preview and media reads succeed through the daemon.
- **MGEN-W-004** A remote or LAN browser shows the same status chip and panel as a local one. Given a browser connected through remote or LAN access with a credential carrying `media:generate`, When a job renders on the desktop, Then the header chip and status panel show the same stage, whole-number percent, queue length and storage summary as a local browser; a credential without `media:generate` sees no chip. Assumption: the Settings > ComfyUI status block is shown remotely only to credentials that may read Settings today.
  - **MGEN-W-004.1** `MGEN-C-112` During a render, a remote browser's header chip and a local browser's header chip show the same stage, percent and queue length.
  - **MGEN-W-004.2** `MGEN-C-111` A remote browser whose credential lacks `media:generate` shows no media generation chip.
