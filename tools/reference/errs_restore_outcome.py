"""Expected outcome of the prompt-cache restore after a chat model is reloaded once ComfyUI released the GPU
(ERRS-C-001), used to judge what the guard driver observed.

Input: {"cache_saved": bool, "reload": "ok" | "failed",
        "running_at_s": seconds after the reload until the engine is running, or null,
        "error_at_s": seconds until the engine reaches its error state, or null,
        "render_at_s": seconds until a new render acquires the GPU, or null,
        "running_model": "same" | "other", "restore": "ok" | "fails"}
Output: {"warn": null | "reload_failed" | "engine_failed" | "not_ready_in_time" | "different_model" | "restore_failed",
         "restore_sent": bool, "cache_kept_for_render": bool}
At equal times a new render is seen first, then running, then the error state. Running at exactly
`value:errs.restore.wait_s` is in time.
"""
from errs_spec_tables import number

WAIT_KEY = "errs.restore.wait_s"


def evaluate(case: dict) -> dict:
    if case["reload"] == "failed":
        return outcome("reload_failed")
    if not case["cache_saved"]:
        return outcome(None)
    first = first_event(case, number(WAIT_KEY))
    if first == "render":
        return outcome(None, is_cache_kept=True)
    if first == "error":
        return outcome("engine_failed")
    if first == "deadline":
        return outcome("not_ready_in_time")
    if case["running_model"] == "other":
        return outcome("different_model")
    return outcome("restore_failed" if case["restore"] == "fails" else None, is_restore_sent=True)


def first_event(case: dict, wait_s: int) -> str:
    """The first of: a new render, running, the error state, all within the wait; else the deadline."""
    candidates = [(case[key], rank, name) for rank, (key, name) in
                  enumerate((("render_at_s", "render"), ("running_at_s", "running"), ("error_at_s", "error")))
                  if case[key] is not None and case[key] <= wait_s]
    return min(candidates)[2] if candidates else "deadline"


def outcome(warn: str | None, is_restore_sent: bool = False, is_cache_kept: bool = False) -> dict:
    return {"warn": warn, "restore_sent": is_restore_sent, "cache_kept_for_render": is_cache_kept}
