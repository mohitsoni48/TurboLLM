# Test support · web

Maps the rules of `common.md` onto the desktop daemon and web client of the web-typescript target. No behaviour is added or overridden here; each line names the files a rule applies to (paths relative to `turbollm/`).

Scope: the file mapping of TSUP-C-010 to TSUP-C-044 for this target.

Not in scope: anything not in `common.md`.

Owns: nothing beyond the mapping below.

Approved by: (pending owner review)

## Mapping

- TSUP-C-002, TSUP-C-011: the flaky files are `web/src/screens/ChatScreen.streaming.test.tsx`, `web/src/lib/use-chat-session.test.tsx`, and the MGGL-C-043.2 test in `src/media/gallery/test/import-archive.test.ts`.
- TSUP-C-010: `src/media/test/test-support/test-backend.ts` (`waitForAccepted(count, deadlineMs)`), and every wait in `src/media/test/test-support/` and `web/src/test/`.
- TSUP-C-012: the import path in `src/media/gallery/import/archive-import.ts`, reached through the boot seam of TSUP-C-020; the hold has a no-op default.
- TSUP-C-020, TSUP-C-021: `src/media/test/test-support/media-daemon.ts` (`bootMediaDaemon`, its `boot` option typed as a partial of the daemon's boot options), `forward-restart.ts` (`MediaSeam`, `restartMediaDaemon`, `bootOnDataDir`), `forward-pair.ts` (`restartForwarder`).
- TSUP-C-022: `src/media/test/test-support/gpu-rig.ts`, `gpu-stand-in.ts`, and `src/media/api/test/test-support/held-rig.ts`, `held-engine.ts`.
- TSUP-C-030: `src/media/test/test-support/store-fixture.ts` (`rawDb`), `src/media/nsfw/test/worker-order.test.ts` (`storedVerdict`); the shared probe is `src/media/test/test-support/storage-probe.ts` on the data folder's `turbollm.db`.
- TSUP-C-031, TSUP-C-032: `src/media/test/test-support/store-access.ts` (`IngressCaller`, one ingress install per daemon, `revoke()`), its callers in `src/media/test`, `src/media/workflows/test`, `src/media/gallery/test`, `src/media/api/test` (including `bootApiWorld` in `src/media/api/test/test-support/jobs-api.ts`), and `src/media/gallery/test/transfer.test.ts`.
- TSUP-C-033: `src/util/atomic-write.ts` (`writeFileAtomicSync` takes text or bytes).
- TSUP-C-034: `src/media/test/test-support/jobs-capture.ts` (`captureDaemonLog`, capturing the two output streams of the process), replacing `src/media/nsfw/test/test-support/judge-log.ts`.
- TSUP-C-040: `web/src/test/mgen-fake-daemon.ts`, `mgch-chat-daemon.ts`, `mggl-gallery-daemon.ts`, `mgch-card-scene.ts`, `mgch-composer-daemon.ts`, and per-test fronts such as the status hold in `web/src/media/nsfw/blur-surfaces.test.tsx`; the page's network calls are the global `fetch`, replaced once.
- TSUP-C-041: `web/src/test/mgch-chat-daemon.ts` (`media_items`), `mggl-gallery-daemon.ts` (`items`), `mggl-scenes.ts` (`chatWithMedia`), `mgnb-scene.ts` (`chatWithResults`).
- TSUP-C-042: `web/src/main.tsx` (the toast host today), moved into `web/src/App.tsx` or `Shell.tsx`; app-level tests such as `web/src/media/nsfw/blur-setting.test.tsx` drop their own host.
- TSUP-C-043: `web/src/test/mggl-gallery-daemon.ts` split into gallery store, gallery routes, transfer routes and fake `XMLHttpRequest` modules behind `installGalleryDaemon`.
- TSUP-C-044: `src/chat/chat-import.test.ts`, `src/chat/chat-routes.import-files.test.ts`; the safety net is `src/chat/chat-import-routes.characterisation.test.ts`.
