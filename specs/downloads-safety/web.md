# Downloads safety · web

How this feature maps onto the browser UI the daemon serves, opened on this computer or from another device over remote or LAN access. All behaviour is in `common.md`; this file only says how a page download reaches the browser's own download manager.

Scope: saving the auto-tune run log from the Model detail dialog's Save action (DLSF-C-030) in a desktop or remote browser.

Not in scope: the other page downloads listed as not in scope in `common.md`; any change to the dialog, its controls or its messages.

Owns: nothing beyond the requirement below.

Approved by: (pending owner review)

- **DLSF-W-001** The run log reaches the browser's download manager without the page reading it. Given a desktop or remote browser, When the user saves tuned settings with the run log download chosen, Then the page requests a run log address and activates a temporary download link to it, the browser's download manager fetches the address and saves the file on the device running the browser, and the page's own script never fetches the address or builds the file from its bytes.
  - **DLSF-W-001.1** `DLSF-C-106` The page's own script requests the run log address and never fetches the address itself; the address is fetched by the browser as a download.
  - **DLSF-W-001.2** `DLSF-C-106` The page creates no object URL for the run log.
