# Media store integrity · web

How this refactor maps onto the web build: the desktop daemon and the browser UI it serves, locally and over remote or LAN access. All behaviour is in `common.md`; this file adds nothing of its own. The daemon side (store, delete, serve, access) has no browser-specific behaviour, and the chat video result of MSTI-C-005 is a browser video element whose source is the gallery view address.

Scope: the daemon of the desktop web build and the browser UI it serves.

Not in scope: the Android app and its on-device daemon (`android.md`).

Owns: nothing beyond `common.md`.

Approved by: (pending owner review)
