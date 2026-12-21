# Media generation workflows · web

How the workflows sub-feature maps onto the browser: the desktop web UI served by the local daemon, and the same UI opened from another device over remote or LAN access. All behaviour is in `common.md`; this file only adds how a workflow file gets from the browser to the daemon.

Scope: choosing a workflow file in a browser, by file picker or by dropping it on the Workflows section.

Not in scope: any difference between local and remote browsers beyond the capability rules of MGWF-C-070 (there is none); saving or exporting workflow files from the browser.

Owns: nothing beyond the requirements below.

Approved by: (pending owner review)

- **MGWF-W-001** A workflow file can be chosen or dropped. Given Settings > Media generation > `string:mgwf.settings.title` in any browser with config write, When the user activates `string:mgwf.import.action` and picks a file, or drops one file on the section, Then the import of MGWF-C-040 starts with that file, its contents are sent only to the daemon the browser is connected to, and a drop of several files or a folder imports nothing and says one file is expected. Assumption: the drop target and the one-file rule.
  - **MGWF-W-001.1** `MGWF-C-104` Dropping one API-format file on the Workflows section opens the mapping step for it.
  - **MGWF-W-001.2** `MGWF-C-104` Dropping two files imports nothing.
  - **MGWF-W-001.3** `MGWF-C-109` From a remote browser, importing a file sends it only to the connected daemon, and the workflow is stored on that daemon.
