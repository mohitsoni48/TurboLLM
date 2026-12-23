# Error surfacing · web

How the error-surfacing rules map onto the web target: the daemon that serves the desktop web UI, and the web UI itself in a local, remote or LAN browser. All behaviour is in `common.md`; this file only names where a warn line goes on this target.

Scope: where the daemon's and the browser's warn lines are written.

Not in scope: any change to what a browser shows; collecting browser logs on the daemon.

Owns: nothing beyond the requirement below.

Approved by: (pending owner review)

- **ERRS-W-001** Warn lines go to the existing diagnostic logs. Given a handled failure in scope, When it is logged under ERRS-C-101, Then a daemon failure is written to the daemon's standard error stream at warning level, and the web app's failure (ERRS-C-008) is written to the browser's developer console at warning level.
  - **ERRS-W-001.1** `ERRS-C-101` A forced daemon failure in scope writes its warn line to the daemon's standard error stream.
  - **ERRS-W-001.2** `ERRS-C-101` The forced unexpected failure of ERRS-C-008.4 writes its warn line to the browser's developer console at warning level.
