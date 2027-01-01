"""The prompt-cache restore after the reload, on the engine's readiness change (GPGS-C-006.4, GPGS-C-103).

Times are milliseconds on the manual clock from the moment the reload's start settles.
Input: {"saved": cache key | null,           the file the unload saved for this model, if any
        "state_at_settle": "running" | "starting" | "error",
        "changes": [{"at_ms", "to": "running" | "error"} | {"at_ms", "acquire": true, "saves": bool}, ...],
        "running_key": cache key,           the running model's cache key once it runs
        "restore": "ok" | "fails",
        "model": model name}
Output: {"restore_at_ms": int | null, "ended_by": "running" | "error" | "acquire" | "deadline" | "nothing saved",
         "carried": bool, "warnings_naming": [model, ...]}
carried: the saved file stays the one the next release restores (a new acquire that saved none).
warnings_naming: one entry per warning logged, the model it names (its wording is not pinned).
"""
DEADLINE_MS = 130_000


def evaluate(wait: dict) -> dict:
    if wait["saved"] is None:
        return outcome(None, "nothing saved")
    if wait["state_at_settle"] == "running":
        return restored_at(0, wait)
    if wait["state_at_settle"] == "error":
        return outcome(None, "error")
    for change in sorted(wait["changes"], key=lambda change: change["at_ms"]):
        if change["at_ms"] > DEADLINE_MS:
            break
        if change.get("acquire"):
            return outcome(None, "acquire", is_carried=not change["saves"])
        if change["to"] == "error":
            return outcome(None, "error")
        return restored_at(change["at_ms"], wait)
    return outcome(None, "deadline")


def restored_at(at_ms: int, wait: dict) -> dict:
    if wait["running_key"] != wait["saved"]:
        return outcome(None, "running")
    warnings = [wait["model"]] if wait["restore"] == "fails" else []
    return outcome(at_ms, "running", warnings=warnings)


def outcome(restore_at_ms, ended_by: str, is_carried: bool = False, warnings: list | None = None) -> dict:
    return {"restore_at_ms": restore_at_ms, "ended_by": ended_by, "carried": is_carried, "warnings_naming": warnings or []}
