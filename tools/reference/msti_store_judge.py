"""Judge of one store attempt against media-store-integrity MSTI-C-002 (a media item has both its record and its file,
or neither), used on what the store flows capture around one registration or one job's save.

Input:
  "store":  "registration" | "job"
  "fault":  "none" | "record_write" | "visibility_write" | "move" | "done_write" | "cancel_while_saving"
            | "restart_after_record" | "restart_after_move" | "restart_during_save" | "restart_at_done_write": what
            the flow made happen to the attempt (done_write: the write of a job's done state failed; cancel_while_saving:
            the job was cancelled, or its API video deleted, while it saved; restart_* are hard stops followed by the
            next start, observed after that start)
  "answer": what the caller was told: a registration "stored" | "refused" | "none" (the daemon stopped before it
            answered); a job's end state "done" | "failed" | "cancelled" | "interrupted"
  "attempt": media IDs the store gave the attempt's items (from the storage probe; empty when none was made)
  "before", "after": snapshots taken before the attempt and once it ended (after the start, for restart_*):
      "files":   media IDs with a file in place in media storage
      "temp":    names in the temporary folder
      "records": media IDs with a record not marked deleted, visible or not
      "listed":  media IDs the listing returns
      "summary_count": items the storage summary counts
  "after" also holds:
      "readable": media IDs whose media read returns the item
      "added":    media IDs a media.added notice named since the attempt began
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  caller_not_told      a failed or stopped attempt answered stored, or its job ended done
  not_interrupted      a job stopped while saving does not read interrupted after the next start (MGEN-C-060.4)
  not_cancelled        a job cancelled while saving does not end cancelled (MSTI-C-008.3)
  store_lost           an attempt with no fault was not stored, or its job did not end done
  file_without_record  a file in place that was not there before has no record
  record_without_file  a record not marked deleted has no file in place
  file_left            a failed or stopped attempt left a file in place
  temp_left            the temporary folder holds a name it did not hold before
  shown                a failed or stopped attempt's item is listed, readable, announced or counted
  not_shown            an attempt with no fault is not listed, readable, announced and counted
"""
SUCCESS_ANSWERS = {"stored", "done"}
JOB_END_REQUIRED = {
    "restart_during_save": ("interrupted", "not_interrupted"),
    "restart_at_done_write": ("interrupted", "not_interrupted"),
    "cancel_while_saving": ("cancelled", "not_cancelled"),
}


def evaluate(observed: dict) -> dict:
    is_faulted = observed["fault"] != "none"
    before, after = observed["before"], observed["after"]
    attempt = set(observed["attempt"])
    violations = storage_violations(before, after)
    violations |= answer_violations(observed, is_faulted)
    if is_faulted:
        violations |= faulted_violations(before, after, attempt)
    else:
        violations |= stored_violations(before, after, attempt)
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def storage_violations(before: dict, after: dict) -> set[str]:
    found = set()
    new_files = set(after["files"]) - set(before["files"])
    if new_files - set(after["records"]):
        found.add("file_without_record")
    if set(after["records"]) - set(after["files"]):
        found.add("record_without_file")
    if set(after["temp"]) - set(before["temp"]):
        found.add("temp_left")
    return found


def answer_violations(observed: dict, is_faulted: bool) -> set[str]:
    answer = observed["answer"]
    if not is_faulted:
        return set() if answer in SUCCESS_ANSWERS else {"store_lost"}
    found = {"caller_not_told"} if answer in SUCCESS_ANSWERS else set()
    required = JOB_END_REQUIRED.get(observed["fault"])
    if required and observed["store"] == "job" and answer != required[0]:
        found.add(required[1])
    return found


def faulted_violations(before: dict, after: dict, attempt: set[str]) -> set[str]:
    found = set()
    if attempt & set(after["files"]):
        found.add("file_left")
    shown = attempt & (set(after["listed"]) | set(after["readable"]) | set(after["added"]))
    if shown or after["summary_count"] != before["summary_count"]:
        found.add("shown")
    return found


def stored_violations(before: dict, after: dict, attempt: set[str]) -> set[str]:
    everywhere = set(after["listed"]) & set(after["readable"]) & set(after["added"])
    is_counted = after["summary_count"] == before["summary_count"] + len(attempt)
    return set() if attempt and attempt <= everywhere and is_counted else {"not_shown"}
