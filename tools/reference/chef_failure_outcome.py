"""How each catch of the telemetry modules, the skill-writing task, the distiller, the learn-folder task (its skill
library import and its distilling) and a part Retry's follow-up ends a failure (CHEF-C-012, CHEF-C-040 to
CHEF-C-044, CHEF-C-104, CHEF-C-113). Expected failures keep the base commit's outcome; any other is unexpected. The
telemetry worker's ingest keeps every catch as today (CHEF-C-040.4); a part Retry's follow-up catches every failure
and logs it (CHEF-C-113).

Input: {"path": one of PATHS, "failure": {"kind": kind, "message": text}}. Kinds: missing, not_permitted, gone (file
errors), unparseable_json, no_json (model output with no JSON object), no_model, engine_refusal, existing_id,
upload_refused, upload_failed, store_failed, forward_failed, quarantine_failed, settle_write_failed, follow_failed,
unexpected (an error object), unexpected_value (a thrown value that is not an error).
Output: {"outcome": what happens, "surfaced": whether a caller or user sees an error, "log": "none" | "rate_limited" |
"with_stack", and "line": the task's closing line where it has one (text in angle brackets stands for the failure's
message, or its text for a value that is not an error)}.
"""
NO_SKILL = "No clear reusable skill found in this conversation."
FILE_ERRORS = {"missing", "not_permitted", "gone"}

EXPECTED = {
    "telemetry_local_file": {kind: "read_as_empty" for kind in FILE_ERRORS},
    "telemetry_queued_event": {"unparseable_json": "event_removed"},
    "telemetry_upload": {"upload_refused": "queue_kept", "upload_failed": "queue_kept"},
    "distiller": {"unparseable_json": "no_skill", "no_json": "no_skill"},
    "learn_folder_entry": {kind: "entry_skipped" for kind in FILE_ERRORS},
    "skill_library_file": {kind: "entry_skipped" for kind in FILE_ERRORS},
    "skill_library_folder": {kind: "entry_skipped" for kind in FILE_ERRORS},
}
EVERY_FAILURE = {
    "telemetry_ingest": {"outcome": "answered_as_today", "surfaced": False, "log": "none"},
    "part_retry_follow": {"outcome": "caught_retry_answer_unchanged", "surfaced": False, "log": "with_stack"},
}
SKILL_TASK = {
    "no_model": ("task_failed", "Could not write a skill: No model loaded."),
    "engine_refusal": ("task_failed", "Could not write a skill: <message>"),
    "unparseable_json": ("task_done", NO_SKILL),
    "no_json": ("task_done", NO_SKILL),
    "existing_id": ("task_done_skill_untouched", None),
}
PATHS = tuple(EXPECTED) + tuple(EVERY_FAILURE) + ("skill_task",)


def evaluate(case: dict) -> dict:
    path, kind = case["path"], case["failure"]["kind"]
    if path not in PATHS:
        raise ValueError(f"unknown path {path!r}")
    if path == "skill_task":
        return skill_task(kind)
    if path in EVERY_FAILURE:
        return dict(EVERY_FAILURE[path])
    if kind in EXPECTED[path]:
        return {"outcome": EXPECTED[path][kind], "surfaced": False, "log": "none"}
    return unexpected(path)


def skill_task(kind: str) -> dict:
    if kind in SKILL_TASK:
        outcome, line = SKILL_TASK[kind]
        result = {"outcome": outcome, "surfaced": outcome == "task_failed", "log": "none"}
        return {**result, "line": line} if line else result
    return {"outcome": "task_failed", "surfaced": True, "log": "with_stack", "line": "<message>"}


def unexpected(path: str) -> dict:
    if path.startswith("telemetry_"):
        return {"outcome": "best_effort", "surfaced": False, "log": "rate_limited"}
    if path == "distiller":
        return {"outcome": "rethrown", "surfaced": True, "log": "none"}
    return {"outcome": "task_failed", "surfaced": True, "log": "with_stack", "line": "<message>"}
