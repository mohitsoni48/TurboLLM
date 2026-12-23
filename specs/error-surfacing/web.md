# Error surfacing · web

How the error-surfacing rules map onto the web target: the daemon that serves the desktop web UI, and the web UI itself in a local, remote or LAN browser. All behaviour is in `common.md`; this file only names where a warn line goes on this target.

Scope: where the daemon's and the browser's warn lines are written; how the forwarding device's rules are checked on this target; the one log capture the checks read.

Not in scope: any change to what a browser shows; collecting browser logs on the daemon.

Owns: nothing beyond the requirement below.

Approved by: (pending owner review)

- **ERRS-W-001** Warn lines go to the existing diagnostic logs. Given a handled failure in scope, When it is logged under ERRS-C-101, Then a daemon failure is written to the daemon's standard error stream at warning level, and the web app's failure (ERRS-C-008) is written to the browser's developer console at warning level.
  - **ERRS-W-001.1** `ERRS-C-101` A forced daemon failure in scope writes its warn line to the daemon's standard error stream.
  - **ERRS-W-001.2** `ERRS-C-101` The forced unexpected failure of ERRS-C-008.4 writes its warn line to the browser's developer console at warning level.
  - **ERRS-W-001.3** `ERRS-C-101` The daemon's warn lines are observed through the one shared daemon log capture (TSUP-C-034), whose entries record each line's stream (standard error or standard output) and level; no second capture is added (ERRS-SF-10).

Forwarding checks on this target (ERRS-SF-6): the desktop daemon becomes a forwarding device only through its media-platform test seam. The forwarding rules (ERRS-C-006, ERRS-C-009, ERRS-C-010, ERRS-C-011, ERRS-C-016) are checked in-process on a linked pair booted with that seam, and ERRS-W-001.1's forwarding case runs the forwarding device as a separate process started from a test entry with the same seam. No production switch is added.

Stream writes on this target (ERRS-SF-3): the daemon's page stream does not report a failed write while the page is still there, so the open-stream failure lines of ERRS-C-003 and ERRS-C-007 guard against a failure this target does not surface today; they are observed at the relays with a scripted stream.
