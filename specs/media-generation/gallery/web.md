# Media generation · gallery · web

How the gallery maps onto the browser: the desktop web UI served by the local daemon, and the same UI opened from another device over remote or LAN access. All behaviour is in `common.md`; this file adds where the gallery lives, how files reach the browser's device, and pointer and keyboard selection.

Scope: the gallery's place and addresses in the web UI; the one-row workspace mode control with Media in it; the list toolbar's search width beside the chat list in Chat and Media; browser downloads of media and exports; uploading a with-media export for import; multi-select with a pointer and keyboard.

Not in scope: the collapsed sidebar rail's icons (unchanged, Media is not in the rail); the list toolbars of Code and Routines; any difference between a desktop and a remote browser beyond the credential rules of MGEN-C-070 (none); browser notifications; drag and drop out of the gallery; opening media in another browser tab outside the viewer.

Owns: the gallery's addresses in the web UI; the layout of the workspace mode control's row and the Chat and Media list toolbar; the web download and upload mechanisms below.

Approved by: (pending owner review)

- **MGGL-W-001** The gallery has its own place and addresses. Media is a segment of the workspace mode control in the same row as Chat and Code, all segments of equal width, at every width the sidebar shows (owner decision, revision 23, replacing the full-width second row); while a text classification model has taken the workspace over, Media is hidden and its addresses redirect as Chat's do (owner decision). Assumption: when the experimental Routines mode is on it joins the same row, and when the row cannot show every label whole, each segment shows its icon only, with its label as accessible name and tooltip; the text classification row stays a full-width row below; the gallery is at `/workspace/media` and the viewer at `/workspace/media/<media ID>`. Given the web UI, When the user picks `string:mggl.title` or opens either address directly, Then the gallery or the viewer of that item opens, and the browser's back from the viewer returns to the grid at the same scroll position.
  - **MGGL-W-001.1** `MGGL-C-101` Opening `/workspace/media` in a new tab shows the gallery, and the workspace mode switcher marks `string:mggl.title`.
  - **MGGL-W-001.2** `MGGL-C-101` Opening `/workspace/media/<media ID>` shows that item in the viewer; for a deleted item it shows `string:mgen.media.deleted`.
  - **MGGL-W-001.3** `MGGL-C-101` Back from the viewer returns to the grid scrolled to the tile that was opened.
  - **MGGL-W-001.4** Retired: replaced by MGGL-W-001.6 to MGGL-W-001.9; Media now shares the row with Chat and Code.
  - **MGGL-W-001.5** `MGGL-C-101` While a text classification model has taken the workspace over, the mode control shows no Media entry, and opening `/workspace/media` lands on the text classification screen as opening a chat address does.
  - **MGGL-W-001.6** `MGGL-C-111` In the expanded sidebar at its narrowest and widest widths, at window widths of 1440 and 820 px, and in the sidebar drawer at 390 px, Chat, Code and Media sit in one row of the workspace mode control.
  - **MGGL-W-001.7** `MGGL-C-111` In each of those layouts the Chat, Code and Media segments have equal widths, within 1 px.
  - **MGGL-W-001.8** `MGGL-C-111` In each of those layouts every segment shows its icon and its whole label, with no label cut or ellipsised.
  - **MGGL-W-001.9** `MGGL-C-111` With a text classification model present but not taking the workspace over, the text classification entry is a full-width row below the Chat, Code and Media row.
- **MGGL-W-002** Downloads and exports reach the browser's own device without passing through page memory. Assumption: the page asks the daemon for a short-lived, single-use download address for the item or export and hands it to the browser's download manager. Given a desktop or remote browser, When the user downloads an item or exports a chat, Then the browser's download manager saves the file with the name of `value:mggl.download.name` or `value:mggl.export.name`, on the device running the browser, and the page's memory does not grow with the file's size.
  - **MGGL-W-002.1** `MGGL-C-104` A remote browser downloading an item saves a file on its own device with bytes equal to the stored file.
  - **MGGL-W-002.2** `MGGL-C-104` Downloading a 1 GiB video grows the page's memory by less than 50 MiB.
  - **MGGL-W-002.3** `MGGL-C-104` A download address used once, or after it expires, answers not found and serves no bytes.
  - **MGGL-W-002.4** `MGGL-C-105` A with-media export is saved by the browser's download manager under `value:mggl.export.name`.
- **MGGL-W-003** Import accepts both export forms and uploads a with-media export as a stream. Given the existing import action, When the user picks a file, Then the picker accepts `.turbollm-chat.json`, `.json` and `.turbollm-chat.zip`, a with-media file is sent to the daemon without being read whole into the page, and the import shows its upload progress as a percent.
  - **MGGL-W-003.1** `MGGL-C-106` The import picker accepts a `.turbollm-chat.zip` file and the import completes.
  - **MGGL-W-003.2** `MGGL-C-106` Importing a 2 GiB with-media file grows the page's memory by less than 50 MiB and shows a rising percent.
- **MGGL-W-004** Several items can be selected with a pointer or the keyboard. Given the gallery, When the user Ctrl-clicks or Cmd-clicks tiles, Shift-clicks a range, or presses Space on focused tiles after `string:mggl.action.select`, and then presses Delete or activates `string:mggl.action.delete`, Then those items are selected and one confirmation of MGGL-C-008 opens.
  - **MGGL-W-004.1** `MGGL-C-107` Ctrl-click on three tiles then Delete opens one confirmation showing 3.
  - **MGGL-W-004.2** `MGGL-C-107` Shift-click from the first to the fifth tile selects five items.
- **MGGL-W-005** The list toolbar beside the chat list keeps a readable search field and does not shift between Chat and Media. Assumption: because the Media screen shows the same chat list as Chat, its toolbar holds the same controls in the same order as Chat's (collapse, search, new chat, new folder, import); buttons that do not fit beside a search field of its minimum width move, last first, into one `string:mggl.sidebar.more` menu. Given the expanded sidebar or the drawer, When Chat or Media is shown at any sidebar width, Then the search field keeps its minimum width, its placeholder shown whole, it sits in the same place with the same width in Chat and in Media, and every toolbar action stays reachable, directly or from `string:mggl.sidebar.more`.
  - **MGGL-W-005.1** `MGGL-C-111` At the sidebar's narrowest and widest widths and in the drawer at 390 px, in Chat and in Media, the search field's placeholder is shown whole.
  - **MGGL-W-005.2** `MGGL-C-111` At the same sidebar width, the search field's left edge and width in Chat equal those in Media, within 1 px.
  - **MGGL-W-005.3** `MGGL-C-111` Switching between Chat and Media at the same sidebar width moves no toolbar control.
  - **MGGL-W-005.4** `MGGL-C-111` At the sidebar's narrowest width, new folder and import are offered in the `string:mggl.sidebar.more` menu, and choosing import there opens the existing import picker.
  - **MGGL-W-005.5** `MGGL-C-109` The `string:mggl.sidebar.more` button is labelled, opens by keyboard, and its menu keeps focus until closed.
