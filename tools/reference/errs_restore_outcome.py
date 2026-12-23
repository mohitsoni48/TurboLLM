"""Expected outcome of the prompt-cache restore after a chat model is reloaded once ComfyUI released the GPU
(ERRS-C-001), used to judge what the guard driver observed.

Input: {"cache_saved": bool, "reload": "ok" | "failed",
        "running_at_ms": milliseconds after the wait began until the engine is running, or null,
        "error_at_ms": milliseconds until the engine reaches its error state, or null,
        "render_at_ms": milliseconds until a new render acquires the GPU, or null,
        "running_model": "same" | "other", "engine_address": "known" | "unknown", "restore": "ok" | "fails"}
Output: {"warn": null | "reload_failed" | "engine_failed" | "not_ready_in_time" | "different_model"
                 | "address_unknown" | "restore_failed",
         "restore_sent": bool, "cache_kept_for_render": bool,
         "warn_names_model": for a skip line or the restore failure's line, whether it names the model the cache was
                             saved from; null with no line or for the reload's own line, which ERRS-C-001.1 pins as is}
The wait ends at `value:errs.restore.deadline_ms`: a state reached earlier counts, one reached at the deadline or later
does not, so running at exactly `value:errs.restore.wait_s` is in time. At equal times a new render is seen first, then
running, then the error state. Only the restore failure's line names the model (ERRS-C-001.7, ERRS-C-001.11).
"""
from errs_spec_tables import number

DEADLINE_KEY = "errs.restore.deadline_ms"
EVENTS = (("render_at_ms", "render"), ("running_at_ms", "running"), ("error_at_ms", "error"))
WAIT_ENDINGS = {"error": "engine_failed", "deadline": "not_ready_in_time"}
UNNAMED_LINES = {None, "reload_failed"}


def evaluate(case: dict) -> dict:
    if case["reload"] == "failed":
        return outcome("reload_failed")
    if not case["cache_saved"]:
        return outcome(None)
    first = first_event(case, number(DEADLINE_KEY))
    if first == "render":
        return outcome(None, is_cache_kept=True)
    if first in WAIT_ENDINGS:
        return outcome(WAIT_ENDINGS[first])
    if case["running_model"] == "other":
        return outcome("different_model")
    if case["engine_address"] == "unknown":
        return outcome("address_unknown")
    return outcome("restore_failed" if case["restore"] == "fails" else None, is_restore_sent=True)


def first_event(case: dict, deadline_ms: int) -> str:
    """The first of: a new render, running, the error state, all before the deadline; else the deadline."""
    candidates = [(case[key], rank, name) for rank, (key, name) in enumerate(EVENTS)
                  if case[key] is not None and case[key] < deadline_ms]
    return min(candidates)[2] if candidates else "deadline"


def outcome(warn: str | None, is_restore_sent: bool = False, is_cache_kept: bool = False) -> dict:
    return {"warn": warn, "restore_sent": is_restore_sent, "cache_kept_for_render": is_cache_kept,
            "warn_names_model": None if warn in UNNAMED_LINES else warn == "restore_failed"}
