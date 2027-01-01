# GPU guard split · web

How the GPU guard split maps onto the desktop daemon that serves the web UI. All behaviour is in `common.md`. The guard runs only in the daemon; the browser sees it only through the existing status read and the existing waits for a model, which do not change.

Scope: the desktop daemon build of `common.md`.

Not in scope: any browser behaviour (none changes).

Owns: nothing beyond `common.md`.

Approved by: (pending owner review)

No overrides.
