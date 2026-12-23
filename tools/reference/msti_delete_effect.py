"""The effect of each delete path on a media item (media-store-integrity MSTI-C-003, MSTI-C-103): every path marks the
item deleted once, announces it once and answers deleted; only the API video delete removes the file before it
answers, unless an export is streaming the item; when that removal fails the delete still answers deleted, logs the
failure once and leaves the file to the orphan sweep (MSTI-SF-5); every other file waits for the orphan sweep
(MGEN-C-054.2).

Input:
  "path":               "single" | "gallery" | "last_reference" | "retention_sweep" | "forwarded" | "import_rollback"
                        | "api_video"
  "is_pinned":          whether a with-media export is streaming the item while it is deleted
  "is_already_deleted": whether the item was marked deleted by an earlier delete through the same path (not used
                        with "api_video", whose repeat answers not found before it reaches the store, MGAP-C-044.4)
  "removal_fails":      whether removing the item's file from media storage would fail if it were attempted (the
                        host will not let the file go)
Output:
  "delete_answers":         what the delete answers its caller ("deleted"; never a server error)
  "media_deleted_notices":  notices this delete sends (0 or 1)
  "read_answers":           what a media read by the owner answers afterwards ("deleted")
  "listed":                 whether listings and the storage summary still count the item
  "file_when_answered":     "present" | "gone": the item's file when the delete has answered or completed
  "file_after_grace":       "gone" | "kept_until_export_ends": once the orphan grace period has passed and the sweep ran
  "removal_failure_logged": whether the daemon log gains one line naming the media ID and the failed removal
"""
REMOVES_FILE_NOW = {"api_video"}


def evaluate(request: dict) -> dict:
    is_pinned = request["is_pinned"]
    attempts_removal = request["path"] in REMOVES_FILE_NOW and not is_pinned
    is_removed = attempts_removal and not request["removal_fails"]
    return {
        "delete_answers": "deleted",
        "media_deleted_notices": 0 if request["is_already_deleted"] else 1,
        "read_answers": "deleted",
        "listed": False,
        "file_when_answered": "gone" if is_removed else "present",
        "file_after_grace": "kept_until_export_ends" if is_pinned else "gone",
        "removal_failure_logged": attempts_removal and request["removal_fails"],
    }
