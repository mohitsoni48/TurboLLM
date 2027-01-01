# Media generation · gallery · android

How the gallery maps onto the Android app. The app shows the daemon's web UI in a full-screen app view; its on-device daemon is a forwarding device, so every generated item of the phone's chats lives on the linked desktop TurboLLM (parent `MGEN-A-001`), and the gallery behaves as MGGL-C-050 and MGGL-C-051 say. Importing a with-media export on the phone stores its media on that computer through the parent's forwarded media register, as MGGL-C-052 and MGGL-C-053 say; the file is picked through the app view's existing system file chooser. Today the app view has no download handling, so a browser-style download does nothing on the phone; this file adds saving to the device's shared Downloads folder for media and exports. The activity handles rotation, folding and dark mode without being recreated (its manifest declares these configuration changes), so those cases need nothing here.

Scope: the workspace mode control and list toolbar in the app view's sidebar drawer; saving a downloaded item or an export to the device's Downloads; the storage permission on older Android versions; a save that is interrupted; a with-media import on the phone that outlasts the app being in the foreground; touch selection.

Not in scope: sharing to other apps; saving to the photo gallery or a user-chosen folder; keeping media on the phone; a gallery of the desktop's own media.

Owns: the strings below and the save-to-Downloads mechanism.

Approved by: (pending owner review)

## Strings

| Key | English |
|---|---|
| `string:mggl.android.saved` | Saved to Downloads |
| `string:mggl.android.open` | Open |
| `string:mggl.android.permission_needed` | TurboLLM needs storage permission to save to Downloads. |
| `string:mggl.android.save_failed` | Could not save to Downloads. |

## Requirements

- **MGGL-A-001** Overrides: MGGL-C-020. A download is saved to the device's shared Downloads folder. Given a phone chat's item whose media host is reachable, When the user downloads it, Then the file is written to the shared Downloads collection (through MediaStore Downloads on Android 10 and later, with no permission prompt) under `value:mggl.download.name`, byte-identical to the item on the media host with its embedded metadata, and `string:mggl.android.saved` appears with `string:mggl.android.open`, which opens the file in an app chosen by the system.
  - **MGGL-A-001.1** `MGGL-C-104` On Android 14, a downloaded item appears in the Downloads folder under `value:mggl.download.name` with bytes equal to the media host's file.
  - **MGGL-A-001.2** `MGGL-C-104` After the save, `string:mggl.android.saved` shows, and `string:mggl.android.open` opens the file through the system's app chooser.
  - **MGGL-A-001.3** `MGGL-C-104` On Android 14, saving asks for no permission.
- **MGGL-A-002** Exports are saved the same way. Given a phone chat, When the user exports it in either form, Then the export file is written to the shared Downloads collection under its name and `string:mggl.android.saved` appears.
  - **MGGL-A-002.1** `MGGL-C-105` A text-only export on the phone appears in the Downloads folder as a `.turbollm-chat.json` file.
  - **MGGL-A-002.2** `MGGL-C-105` A with-media export on the phone appears in the Downloads folder under `value:mggl.export.name`, with each media file byte-identical to the media host's.
- **MGGL-A-003** On Android 7 to 9, saving asks for storage permission once. Assumption: the app's existing storage permission entries (limited to Android 10 and older) are used. Given Android 7, 8 or 9 without the storage permission, When the user first saves a download or export, Then the system permission prompt is shown; if granted the file is saved; if refused `string:mggl.android.permission_needed` is shown and nothing is saved.
  - **MGGL-A-003.1** `MGGL-C-104` On Android 9, refusing the permission shows `string:mggl.android.permission_needed` and leaves no file in Downloads.
  - **MGGL-A-003.2** `MGGL-C-104` On Android 9, granting the permission saves the file in Downloads.
- **MGGL-A-004** An interrupted save leaves no partial file. Given a save to Downloads is in progress, When the link drops, storage runs out, or the app is closed, Then no partial file remains visible in Downloads and `string:mggl.android.save_failed` is shown if the app is still open; a save started before the app goes to the background completes while the engine foreground service runs.
  - **MGGL-A-004.1** `MGGL-C-104` Cutting the link mid-save leaves no file in Downloads and shows `string:mggl.android.save_failed`.
  - **MGGL-A-004.2** `MGGL-C-104` A download of a 500 MB video started before the app goes to the background is complete in Downloads when the app returns.
- **MGGL-A-005** Retired: replaced by MGGL-C-052 and MGGL-C-053; the parent now forwards media registration, so a with-media import on the phone carries its media to the linked computer.
- **MGGL-A-006** Tiles are selected by touch. Given the gallery on the phone, When the user long-presses a tile, Then selection mode starts with that tile selected, further taps add or remove tiles, and `string:mggl.action.delete` opens one confirmation of MGGL-C-008; the system back gesture leaves selection mode first, then the viewer, then the gallery.
  - **MGGL-A-006.1** `MGGL-C-107` Long-pressing a tile and tapping two more selects three, and delete asks once showing 3.
  - **MGGL-A-006.2** `MGGL-C-101` With selection mode on, system back clears the selection and keeps the gallery open.
- **MGGL-A-007** A with-media import keeps going while the app is in the background. Assumption: the import runs in the on-device daemon, which the engine foreground service keeps alive, so uploading media to the linked computer does not depend on the app view being shown. Given a with-media import on the phone has started, When the app goes to the background, Then the import completes or is refused as MGGL-C-052 and MGGL-C-053 say, and the outcome is shown when the app returns; when the app process is stopped instead, the import leaves nothing as MGGL-C-043 says.
  - **MGGL-A-007.1** `MGGL-C-110` A with-media import of 500 MB started before the app goes to the background has created the chat with all its media on the linked computer when the app returns.
  - **MGGL-A-007.2** `MGGL-C-110` Force-stopping the app mid-import leaves no imported chat on the phone, and once the link is up the media host holds none of that import's items.
- **MGGL-A-008** Overrides: MGGL-W-001, MGGL-W-005. The app view shows the same workspace sidebar, without Code (not offered on Android), so Chat and Media share the one row as equal segments and the list toolbar follows MGGL-W-005. Given the phone in portrait or landscape, When the sidebar drawer is opened in Chat or in Media, Then Chat and Media sit in one row of equal segments with whole labels, and the search field shows its whole placeholder in the same place and width in both modes.
  - **MGGL-A-008.1** `MGGL-C-111` On a phone 390 dp wide in portrait, the drawer shows Chat and Media in one row, segments of equal width within 1 dp, each with its whole label.
  - **MGGL-A-008.2** `MGGL-C-111` On the same phone, the search field's placeholder is shown whole, and its left edge and width are the same in Chat and in Media.
