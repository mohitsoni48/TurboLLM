"""The reverse gate's pre-start check (GPGS-C-007), kept by the split.

Input: {"settings": {"enabled": bool, "reverse_gate": bool, "address": text},
        "claimed": bool,                    a holder claims the GPU when the check starts
        "checks": int,                      pre-start checks that start together (default 1)
        "answer": "ok" | "status:<code>" | "refused" | "timeout" | "other",
        "acquire_during_request": bool}     an acquire begins while the request is outstanding
Output: {"requests": [request, ...], "warnings": int, "outcome": "load goes on" | "refused: <paused text>"}
request: {"method", "url", "content_type", "body", "timeout_ms"}. Every check that starts together has the
same outcome; one request serves them all.
"""
PAUSED_TEXT = "ComfyUI is rendering — model loading is paused until its queue finishes."
TIMEOUT_MS = 10_000
FREE_BODY = {"unload_models": True, "free_memory": True}


def evaluate(check: dict) -> dict:
    if check["claimed"]:
        return {"requests": [], "warnings": 0, "outcome": f"refused: {PAUSED_TEXT}"}
    settings = check["settings"]
    is_asked = settings["enabled"] and settings["reverse_gate"] and bool(settings["address"])
    requests = [free_request(settings["address"])] if is_asked else []
    warnings = answer_warnings(check["answer"]) if is_asked else 0
    is_refused = is_asked and check.get("acquire_during_request", False)
    return {"requests": requests, "warnings": warnings,
            "outcome": f"refused: {PAUSED_TEXT}" if is_refused else "load goes on"}


def free_request(address: str) -> dict:
    return {"method": "POST", "url": f"{address.rstrip('/')}/free", "content_type": "application/json",
            "body": FREE_BODY, "timeout_ms": TIMEOUT_MS}


def answer_warnings(answer: str) -> int:
    """A refused connection is silent; a non-success status, the timeout and any other error warn once."""
    return 0 if answer in ("ok", "refused") else 1
