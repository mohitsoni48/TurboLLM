# Media generation · NSFW blur · web

How the blur maps onto the browser: the desktop web UI served by the local daemon and the same UI opened over remote or LAN access. All behaviour is in `common.md`; this file only adds what is specific to browser tabs.

Scope: how the daemon's one setting and per-tab reveals behave across tabs and remote browsers.

Not in scope: a per-browser blur setting; preventing the browser's own "save image" or "open image in new tab" from reaching the original file (blur is not access control, MGNB-C-001).

Owns: nothing beyond the requirements below.

Approved by: (pending owner review)

- **MGNB-W-001** Every browser of a daemon follows its one setting, and each tab reveals on its own. Given two tabs, local or remote, connected to the same daemon, When the setting is changed in one tab or an item is revealed in one tab, Then the setting change applies in both tabs without a reload, and the reveal applies only in the tab where it was made.
  - **MGNB-W-001.1** `MGNB-C-106` Turning the setting on in a remote browser blurs a flagged item in an open local tab without a reload.
  - **MGNB-W-001.2** `MGNB-C-103` Revealing an item in one tab leaves it blurred in a second tab of the same browser.
