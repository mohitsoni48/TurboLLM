# Error surfacing · common

TurboLLM's daemon and web app already handle many failures on their own: a prompt-cache restore that is skipped, a page whose live-update stream breaks, a queued delete that cannot reach the media host, a config file whose permissions cannot be tightened. In several places that handling is silent, so nobody can tell afterwards why something did not happen, and in two places the silence loses data (a malformed attachments row lets its files be collected; an item deleted on the media host stays live on the forwarding device). This refactor makes each of those failures visible, as one log line or as an answer to the caller with a defined outcome, and fixes the two data-loss cases the accepted proposals name. Everything else the user sees stays as it is; requirements marked "characterisation" pin today's behaviour so the change can be checked against it.

Scope: the accepted refactor proposals in `REFACTOR-PROPOSALS.md`: first section RP-5 (swallowed errors in the ComfyUI guard's prompt-cache restore, the invalidation bus, the invalidation stream, the Engines card restart and the attachment janitor); media-generation/gallery section RP-6 (the forwarding device's queued delete flush), RP-7 (the media relay's failed write), RP-16 (chat import's lost parse error, as it stands after the gallery's import moved out of the chat screen), RP-20 (forwarded registration request key, characterisation only) and RP-21 (media relay backlog, characterisation plus a log line when a subscriber is closed); media-generation/nsfw-blur section RP-2 (forwarded media reads that ignore the host's answer, and reconciliation on link return), RP-6 (no link-down report when the first open fails), RP-7 (comment-only catches in the config load) and RP-59 (the classifier process exiting before it answers queued requests). Target: web (daemon and web app). Built on the branch that holds every media-generation part; not merged to main by this feature.

Not in scope: any other proposal in `REFACTOR-PROPOSALS.md`, including nsfw-blur RP-3 (`localItem` copying the host record) and RP-4/RP-5 of that section; opening an imported chat by its address (SF-32, left to the owner, RP-16); changing how a finished forwarded job adopts its outputs (`adoptOutputs` keeps today's answers, RP-2); retrying a failed delete flush on a timer (it is retried on the next link event and the next delete, RP-6); new user-visible text, controls or states; changes to the parent's failure categories, wire shapes or strings; Android-only behaviour; the excluded items listed under "Exclusions" below.

Owns: the log-line rule for failures handled in scope (ERRS-C-101); the fail-closed rule of the attachment collection (ERRS-C-107); the forwarding device's single delete-flush task (ERRS-C-103); the forwarding device's host-record read and link-return reconciliation (ERRS-C-104); the forwarding link-state report (ERRS-C-105); the classifier process's drain on close (ERRS-C-108). It cites and does not restate: media-generation (MGEN-C-035 model start failures, MGEN-C-053 and MGEN-C-057 media lifetime and notices, MGEN-C-105 event channel, MGEN-C-107 forwarding), media-generation/gallery (MGGL-C-042 import refusals, MGGL-C-051 forwarded deletes), media-generation/nsfw-blur (MGNB-C-012 forwarded classifier state, the classifier process contract), and the existing invalidation channel, attachment storage and config store.

Approved by: (pending owner review)

## Terms

- **Warn line**: one line in the daemon's log (or, in the web app, the client's diagnostic log) at warning level, written under ERRS-C-101.
- **Handled failure**: a failure the code catches and recovers from without failing its caller: the work is skipped, retried later or ended.
- **Characterisation**: a requirement or criterion that pins behaviour as it is on the branch before this refactor. It must hold both before and after the change.
- **Forwarding device**: a TurboLLM whose media backend is the forwarding backend (MGEN-C-107); its **media host** is the linked TurboLLM that stores the files.
- **Host record**: the media host's answer for one item, read over the link: `live`, `deleted`, `unreachable`, `forbidden` or `not_found`.
- **Relay**: one page's subscription to media events on the event channel (MGEN-C-105).
- **Invalidation stream**: one page's subscription to the daemon's change keys (the existing invalidation channel).

## Values

| Name | Value | Note |
|---|---|---|
| `value:errs.restore.wait_s` | 130 | Characterisation: how long the prompt-cache restore waits for the reloaded chat model to be running |
| `value:errs.relay.max_pending_events` | 1000 | Characterisation: unsent job and status events a relay may hold before it is resynced with a snapshot |
| `value:errs.relay.max_pending_notices` | 50000 | Characterisation: unsent media notices a relay may hold before it is closed |

## Exclusions

Parts of the in-scope proposals this spec leaves out, for the owner to confirm:

- RP-5 (first section), engine restart (`engine-lifecycle.ts`): already reports its failure as a warn line and the failed-load state on this branch (SB-1); only characterised (ERRS-C-004), not changed.
- Gallery RP-16: the page no longer parses the chat file for the import; the daemon answers `invalid` (MGGL-C-042). Opening the imported chat by address (SF-32) is not done here.
- Gallery RP-20 and RP-21: already fixed on the branch; only characterised (ERRS-C-009, ERRS-C-007), plus the one warn line when a relay is closed past its bound.
- Nsfw-blur RP-2: `adoptOutputs` is not moved onto the host record; a done job whose outputs cannot be read is still taken again on the next resync. A host `not_found` answer on a read does not delete the device's record (see ERRS-C-010.6).
- Nsfw-blur RP-6: forwarded jobs do not react to the new `down` report; only followers of the link (MGNB-C-012's state) hear it.
- Nsfw-blur RP-59: no change to the classifier's request and answer lines.

## Product requirements

- **ERRS-C-001** A skipped prompt-cache restore after a GPU swap says why. Given a chat model reloaded after ComfyUI released the GPU with a prompt cache saved on the way in, When the restore is not made because the engine is in its error state, is not running within `value:errs.restore.wait_s`, or a different model is running, Then a warn line names the reason and the chat model keeps serving with its prompt re-prefilled as today; When a new render takes the GPU during the wait, Then no warn line is written (characterisation: the cache file is kept for that render's release).
  - **ERRS-C-001.1** `ERRS-C-101` (characterisation) A reload after ComfyUI that fails writes the warn line `reload after ComfyUI failed` with the error's message.
  - **ERRS-C-001.2** `ERRS-C-101` With the engine reaching its error state during the wait, a warn line says the prompt-cache restore was skipped because the engine failed, and no restore request is sent.
  - **ERRS-C-001.3** `ERRS-C-101` With the engine not running within `value:errs.restore.wait_s`, a warn line says the restore was skipped because the model was not ready in time, and no restore request is sent.
  - **ERRS-C-001.4** `ERRS-C-101` With a different model running than the one the cache was saved from, a warn line says the restore was skipped because a different model is running, and no restore request is sent.
  - **ERRS-C-001.5** `ERRS-C-101` (characterisation) With a new render acquiring the GPU during the wait, no warn line about the restore is written and the cache file stays the one that render's release restores.
  - **ERRS-C-001.6** `ERRS-C-101` (characterisation) With the restore request failing, a warn line says the cache could not be restored, and the chat model is still running afterwards.

- **ERRS-C-002** One page's broken live-update listener is logged without costing other pages their updates. Given two subscribers on the daemon's invalidation bus, When one throws while it is handed a window of keys, Then the other still receives that window, and the failure is logged once for that subscriber.
  - **ERRS-C-002.1** `ERRS-C-109` (characterisation) With one subscriber throwing, the other subscriber receives every key of the same window.
  - **ERRS-C-002.2** `ERRS-C-101` The first failure of a subscriber writes one warn line with the error's message and the number of keys in the window, and no key names.
  - **ERRS-C-002.3** `ERRS-C-109` Further failures of the same subscriber write no further warn line.

- **ERRS-C-003** A write to an open invalidation stream that fails is logged; a write to a page that has gone is not. Given a page subscribed to the invalidation stream, When a keep-alive or a key write fails, Then nothing is logged if the page has left, and one warn line per connection is written if the stream is still open; delivery of later keys continues as today.
  - **ERRS-C-003.1** `ERRS-C-106` (characterisation) A keep-alive or key write that fails after the page has left writes no warn line.
  - **ERRS-C-003.2** `ERRS-C-106` A keep-alive write that fails while the stream is still open writes one warn line naming the keep-alive and the error's message.
  - **ERRS-C-003.3** `ERRS-C-106` A key write that fails while the stream is still open writes one warn line naming the invalidation write and the error's message, without the keys.
  - **ERRS-C-003.4** `ERRS-C-109` A second failed write on the same connection writes no further warn line.
  - **ERRS-C-003.5** `ERRS-C-106` (characterisation) After a failed key write, keys heard later are still written to that connection.

- **ERRS-C-004** (characterisation) A failed Restart on the Engines card shows and is logged. Given the Engines card's Restart on the same engine, When the restart fails, Then the request was already answered as accepted, the engine shows its failed-load state (MGEN-C-035), and a warn line says the engine restart failed.
  - **ERRS-C-004.1** `ERRS-C-101` (characterisation) The restart request is answered as accepted before the restart finishes.
  - **ERRS-C-004.2** `ERRS-C-101` (characterisation) A restart that fails leaves the engine in its failed-load state.
  - **ERRS-C-004.3** `ERRS-C-101` (characterisation) A restart that fails writes the warn line `engine restart failed` with the error.

- **ERRS-C-005** A chat message whose attachments cannot be read never loses its images. Given a message row whose attachments value is not a readable list, When the attachment cleanup runs, Then no attachment file is deleted in that run, the row is left unchanged, and a warn line names the message ID; the other cleanup steps still run.
  - **ERRS-C-005.1** `ERRS-C-107` With one message row naming an attachment file in a malformed attachments value, a cleanup run deletes no attachment file, including files older than the grace period that no readable row names.
  - **ERRS-C-005.2** `ERRS-C-101` That run writes a warn line naming the message ID and no part of the attachments value.
  - **ERRS-C-005.3** `ERRS-C-107` A row with inline images whose attachments value is malformed is left byte-for-byte unchanged by the backfill and is named in a warn line.
  - **ERRS-C-005.4** `ERRS-C-107` (characterisation) In the same run, the media, folder-file and thumbnail sweeps still run.
  - **ERRS-C-005.5** `ERRS-C-107` (characterisation) With every row readable, unreferenced attachment files older than the grace period are deleted and referenced ones kept.
  - **ERRS-C-005.6** `ERRS-C-107` After the malformed row is repaired or deleted, the next run deletes unreferenced files again.

- **ERRS-C-006** A forwarding device's queued deletes are sent once, survive a failure and finish before stop. Given a forwarding device with media items on its host, When items are deleted on the device, Then each delete reaches the host once, in order, when the host can be reached; a flush that fails is logged and its deletes stay queued until the next link event or delete; stopping the daemon waits for a flush under way.
  - **ERRS-C-006.1** `ERRS-C-103` (characterisation) With the host reachable, a delete made on the device deletes the item on the host (MGGL-C-051).
  - **ERRS-C-006.2** `ERRS-C-103` (characterisation) With the host unreachable, a delete stays queued and is sent after the link returns.
  - **ERRS-C-006.3** `ERRS-C-101` A flush that fails writes a warn line with the error's message, and its unsent deletes stay queued.
  - **ERRS-C-006.4** `ERRS-C-103` After a failed flush, the next link-up sends the deletes still queued.
  - **ERRS-C-006.5** `ERRS-C-103` Two deletes made while a flush is under way each reach the host exactly once, in the order they were made, with no second flush running at the same time.
  - **ERRS-C-006.6** `ERRS-C-103` Stopping the daemon while a flush waits on the host completes only after that flush has ended, with no warn line about the flush.
  - **ERRS-C-006.7** `ERRS-C-103` (characterisation) Deletes not sent before stop are still queued at the next start and sent once the host can be reached.

- **ERRS-C-007** A page's media events never stop without a trace. Given a page subscribed to media events, When a write to it fails, Then a page that has gone is closed silently, and any other failure is logged with the event name and then closes the subscription; When the page falls too far behind, Then the existing backlog rule holds (characterisation) and a close past the hard bound is logged.
  - **ERRS-C-007.1** `ERRS-C-106` (characterisation) A write that fails because the page has gone closes the relay with no warn line.
  - **ERRS-C-007.2** `ERRS-C-106` An event whose data cannot be serialised writes one warn line naming the event name and the reason, with no event data, and closes the relay.
  - **ERRS-C-007.3** `ERRS-C-106` A snapshot that fails to build writes one warn line naming the snapshot event and the reason, and closes the relay.
  - **ERRS-C-007.4** `ERRS-C-106` (characterisation) Past `value:errs.relay.max_pending_events` unsent job and status events, those events are replaced by one snapshot, and every unsent `media.added`, `media.deleted` and `media.verdict` notice is still sent once, in order, before it.
  - **ERRS-C-007.5** `ERRS-C-106` (characterisation) A resync drops the waiting preview frame, and the next preview frame is sent after the snapshot.
  - **ERRS-C-007.6** `ERRS-C-106` (characterisation) Past `value:errs.relay.max_pending_notices` unsent media notices, the relay is closed.
  - **ERRS-C-007.7** `ERRS-C-101` A relay closed past `value:errs.relay.max_pending_notices` writes one warn line naming the bound.

- **ERRS-C-008** Importing a chat file keeps its refusal text and never fails silently. Given the chat import, When a file is picked, Then it is sent to the daemon as today and a refusal shows its result line; When reading the file for the model it names fails in an unexpected way, Then the failure is logged in the client's diagnostic log and the import still goes ahead.
  - **ERRS-C-008.1** `ERRS-C-101` (characterisation) A file that is not a chat export shows `string:mggl.import.invalid`.
  - **ERRS-C-008.2** `ERRS-C-101` (characterisation) A chat file that is not valid JSON is still sent to the daemon and shows no model-mismatch banner.
  - **ERRS-C-008.3** `ERRS-C-101` (characterisation) A successful import opens the imported chat.
  - **ERRS-C-008.4** `ERRS-C-101` An unexpected failure while reading the file for its model writes one warn line in the client's diagnostic log, leaves no unhandled rejection, and the import is still sent.

- **ERRS-C-009** (characterisation) A retried forwarded registration makes one item. Given a forwarding device registering a file with the caller's request key, When the same registration is retried with that key, Then the earlier item is answered and the host holds one item for it.
  - **ERRS-C-009.1** `ERRS-C-104` (characterisation) A retry with the same request key answers the same media ID, and the host lists one item.
  - **ERRS-C-009.2** `ERRS-C-104` (characterisation) A retry with the same request key while the host cannot be reached answers the earlier item without contacting the host.
  - **ERRS-C-009.3** `ERRS-C-104` (characterisation) The request key the host receives is the caller's.

- **ERRS-C-010** An item deleted on the media host is deleted on the forwarding device. Given a forwarding device holding a record of an item on its host, When the device reads the item and the host says it is deleted, Then the device deletes its record and answers the item as deleted; When the link returns, Then every item of this link that the host no longer lists is deleted on the device. Each such delete is announced once (MGEN-C-057) and is not sent back to the host.
  - **ERRS-C-010.1** `ERRS-C-104` (characterisation) With the host answering the item as live, a read on the device answers the device's record.
  - **ERRS-C-010.2** `ERRS-C-104` With the host answering the item as deleted, a read on the device answers the deleted view, and a later device list no longer includes it.
  - **ERRS-C-010.3** `ERRS-C-104` That delete is announced once as `media.deleted` on the device, and no delete for it is queued for the host.
  - **ERRS-C-010.4** `ERRS-C-104` With the host answering the item as deleted, asking the device for a transfer or export address of it answers not found.
  - **ERRS-C-010.5** `ERRS-C-104` (characterisation) With the host unreachable, a read answers `host_unreachable` naming the machine, and with the host refusing the token it answers `forward_forbidden`; the device record stays live in both.
  - **ERRS-C-010.6** `ERRS-C-104` Assumption: with the host answering not found, a read answers not found and the device's record stays live.
  - **ERRS-C-010.7** `ERRS-C-104` On link return, an item of this link deleted on the host while the link was down is deleted on the device and announced once.
  - **ERRS-C-010.8** `ERRS-C-104` On link return, items the host still lists stay live on the device.
  - **ERRS-C-010.9** `ERRS-C-104` With the host becoming unreachable before its list has been read to the end, no item is deleted on the device by that link return.
  - **ERRS-C-010.10** `ERRS-C-104` An item registered on the device after the link-return listing began is not deleted by that reconciliation.

- **ERRS-C-011** A forwarding device that starts while its host is down reports the link as down. Given a forwarding device whose host cannot be reached at start, When the first attempt to open the host's event stream fails, Then the link's followers hear one `down` report naming the link and a warn line names the machine, and they hear `opened` when it opens.
  - **ERRS-C-011.1** `ERRS-C-105` With the host down at start, followers hear one `down` report after the first failed attempt.
  - **ERRS-C-011.2** `ERRS-C-105` Further failed attempts while still down add no `down` report.
  - **ERRS-C-011.3** `ERRS-C-101` The first failed attempt writes one warn line naming the host's machine; further failed attempts while still down write none.
  - **ERRS-C-011.4** `ERRS-C-105` (characterisation) When the stream opens, followers hear `opened`, then queued cancels and deletes are sent.
  - **ERRS-C-011.5** `ERRS-C-105` (characterisation) When an open stream drops, followers hear the drop, and jobs on that link show `reconnecting` naming the host.
  - **ERRS-C-011.6** `ERRS-C-105` Assumption: forwarded jobs restored at start with the host down keep today's state; the `down` report does not mark them `reconnecting`.

- **ERRS-C-012** The config load says when its best-effort file work fails. Given the config file is loaded at start, When tightening the file's permissions fails or removing a dead save's temp file fails, Then the load still succeeds and a warn line names the path and the error code.
  - **ERRS-C-012.1** `ERRS-C-101` With tightening the config file's permissions failing, the daemon starts with the loaded config and a warn line names the config path and the error code.
  - **ERRS-C-012.2** `ERRS-C-101` With removing a dead save's temp file failing, the load continues and a warn line names that temp file's path and the error code.
  - **ERRS-C-012.3** `ERRS-C-101` (characterisation) When both succeed, no warn line is written.
  - **ERRS-C-012.4** `ERRS-C-101` Neither warn line contains any part of the config file's contents.

- **ERRS-C-013** The classifier process answers every request it was sent before its input closed. Given the classifier process, When it is sent requests and its input then closes, Then it answers each, in order, before it exits with success.
  - **ERRS-C-013.1** `ERRS-C-108` A load followed by a frame, with input closed straight after, gets both answers, in that order, and then the process exits with status 0.
  - **ERRS-C-013.2** `ERRS-C-108` (characterisation) With input closed and nothing pending, the process exits with status 0.
  - **ERRS-C-013.3** `ERRS-C-108` (characterisation) A frame sent with no model loaded is answered `ok: false` with an error, and the requests after it are still answered.

## Engineering requirements

- **ERRS-C-101** Engineering. Serves: ERRS-C-001, ERRS-C-002, ERRS-C-004, ERRS-C-005, ERRS-C-006, ERRS-C-007, ERRS-C-008, ERRS-C-011, ERRS-C-012. Every handled failure in scope writes one warn line that names the component, what was being done, and the error's message or code. A warn line never contains a prompt, file or message contents, attachment data, event data, change keys, a token or a credential; identifiers (message ID, media ID, machine name, file path) may appear. No handled failure in scope changes the answer to its caller except where a requirement above says so. Given each failure site, When it fails, Then exactly the line its requirement names is written.
  - **ERRS-C-101.1** `ERRS-C-101` For every site in scope, a test forces the failure and finds one warn line naming the component and the error's message or code.
  - **ERRS-C-101.2** `ERRS-C-101` With a forced failure carrying a known token, prompt and file contents in its inputs, none of them appears in any warn line written.
- **ERRS-C-103** Engineering. Serves: ERRS-C-006. The forwarding module owns one delete-flush task per daemon: a delete or a link-up starts it if it is not running, and asks the running one to go round again if it is; stop waits for it to settle before the database closes. A failure is logged, leaves the queue as it is, and is retried by the next delete or link-up.
  - **ERRS-C-103.1** `ERRS-C-103` A delete made while a flush is running is sent by that task before it settles, with no second task started.
- **ERRS-C-104** Engineering. Serves: ERRS-C-009, ERRS-C-010. One read of the host record turns the host's answer into `live`, `deleted`, `unreachable`, `forbidden` or `not_found`, and both the item read and the reachability check use it. `deleted` deletes the device's record as a host delete announcement does (MGEN-C-057.7). On link return, after queued cancels and deletes, the device pages the host's list of this link's items to its end, then deletes every item of this link recorded before the listing began that the list did not name; a list that cannot be read to the end deletes nothing. A registration key always comes from the caller and is never made up below it once the caller supplied one.
  - **ERRS-C-104.1** `ERRS-C-104` A host list split over several pages is read to its last page before any item is deleted.
- **ERRS-C-105** Engineering. Serves: ERRS-C-011. The host connection reports one link-state stream to its followers: `down` after the first failed attempt to open and after an open stream drops, `opened` on every successful open; a state is reported only when it changes.
  - **ERRS-C-105.1** `ERRS-C-105` Starting with the host down, then bringing it up, followers hear exactly `down` then `opened`.
- **ERRS-C-106** Engineering. Serves: ERRS-C-003, ERRS-C-007. A write to a page's stream tells a page that has gone (the stream aborted or closed) from any other failure: the first is silent; the second is logged under ERRS-C-101 with the write's event name. The media relay closes after either; the invalidation stream keeps its existing handling after either.
  - **ERRS-C-106.1** `ERRS-C-106` A write failing with the stream already marked aborted is classed as gone; a write failing with the stream open is classed as a failure.
- **ERRS-C-107** Engineering. Serves: ERRS-C-005. The attachment collection fails closed: a row whose attachments value cannot be read as a list is never treated as naming no files. The collection deletes nothing in a run that found such a row; the backfill skips such a row. Each such row is logged by message ID.
  - **ERRS-C-107.1** `ERRS-C-107` A run that met a malformed row reports zero attachment files deleted.
- **ERRS-C-108** Engineering. Serves: ERRS-C-013. The classifier process answers requests in arrival order and, when its input closes, waits for every answer to be written before it exits. Its request handling and loaded model live in one object made by the process entry, so the handling can be driven in a test without starting a process, and two such objects share no loaded model.
  - **ERRS-C-108.1** `ERRS-C-108` Two request handlers made in one test answer independently: a model loaded in one leaves the other answering `no model loaded`.
- **ERRS-C-109** Engineering. Serves: ERRS-C-002, ERRS-C-003. Repeated handled failures of the same subscriber or connection write at most one warn line for its lifetime, so a broken page cannot fill the log; delivery to every other subscriber is unaffected.
  - **ERRS-C-109.1** `ERRS-C-109` A subscriber failing on every one of 100 windows produces exactly one warn line.

## Design concerns

- `boundaries-and-data-ownership`: applies. The media host owns an item's lifetime and the device follows it (ERRS-C-010, ERRS-C-104); the forwarding module owns the one delete-flush task (ERRS-C-006, ERRS-C-103); the attachment collection never decides a file is unowned from an unreadable row (ERRS-C-005, ERRS-C-107).
- `concurrency-and-idempotency`: applies. One flush task, each delete sent once in order (ERRS-C-006, ERRS-C-103); a retried registration with the caller's key makes one item (ERRS-C-009, ERRS-C-104); reconciliation ignores items registered after its listing began (ERRS-C-010); classifier answers stay in arrival order (ERRS-C-013, ERRS-C-108).
- `lifecycle-recovery-and-persistence`: applies. Stop waits for the flush and unsent deletes stay queued for the next start (ERRS-C-006); a forwarding device that starts with its host down reports it (ERRS-C-011, ERRS-C-105); the classifier drains before exit (ERRS-C-013); the restore skip after a reload is logged (ERRS-C-001).
- `network-sync-and-ordering`: applies. Host-deleted items are reconciled on read and on link return, never from a partial list (ERRS-C-010, ERRS-C-104); link state is reported as `down` and `opened` (ERRS-C-011, ERRS-C-105); media notices keep their order through a resync (ERRS-C-007); queued deletes go in order (ERRS-C-006).
- `performance-and-scalability`: applies. Repeated failures log at most once per subscriber or connection (ERRS-C-002, ERRS-C-003, ERRS-C-109); reconciliation pages the host's list rather than reading items one by one (ERRS-C-104); the relay bounds are unchanged (ERRS-C-007).
- `resource-use`: applies. A relay past its hard bound is closed so its backlog is freed (ERRS-C-007); the classifier process still exits once its input closes and its answers are written (ERRS-C-013); no new timer or retry loop is added (ERRS-C-103).
- `privacy-and-security`: applies. Warn lines carry identifiers only, never prompts, contents, attachment data, event data, keys or tokens (ERRS-C-101); a failure to tighten the config file's permissions is no longer silent (ERRS-C-012); a host-deleted item stops being readable through the device (ERRS-C-010).
- `accessibility-and-localization`: does not apply. The feature adds no user-visible text, control or state; the one string it shows (`string:mggl.import.invalid`) is the gallery's and unchanged, and warn lines are operator diagnostics in the daemon's existing untranslated log.
- `observability-and-release`: applies. Every handled failure in scope writes one warn line by ERRS-C-101 (ERRS-C-001, ERRS-C-002, ERRS-C-003, ERRS-C-004, ERRS-C-005, ERRS-C-006, ERRS-C-007, ERRS-C-008, ERRS-C-011, ERRS-C-012). No feature flag: the change ships with the media-generation branch for the web target and is not merged to main by this feature.
