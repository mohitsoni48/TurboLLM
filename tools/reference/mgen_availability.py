"""Availability and what a submission does with it (MGEN-C-002 to MGEN-C-006, MGEN-C-107, MGEN-C-110).

Input for ComfyUI: {"backend": "comfyui", "address": text, "is_local": bool, "install_known": bool,
                    "health": "answers" | "silent", "is_starting": bool}.
Input for forwarding: {"backend": "forward", "link": null | {"is_reachable": bool, "supports_media": bool,
                       "grants_media_generate": bool}}.
Output: {"availability": state, "submission": "accepted" | "refused:<category>"}. A silent remote ComfyUI
accepts the job, which then fails at the front of the queue (MGEN-C-003); setup failures refuse it.
"""
REFUSING = {"not_configured", "forward_not_configured", "forward_unreachable", "forward_forbidden"}


def evaluate(setup: dict) -> dict:
    state = comfyui_state(setup) if setup["backend"] == "comfyui" else forwarding_state(setup.get("link"))
    return {"availability": state, "submission": f"refused:{state}" if state in REFUSING else "accepted"}


def comfyui_state(setup: dict) -> str:
    if not setup["address"]:
        return "not_configured"
    if setup.get("is_starting"):
        return "starting"
    if setup["health"] == "answers":
        return "ready"
    if setup["is_local"] and setup["install_known"]:
        return "stopped_startable"
    return "unreachable"


def forwarding_state(link) -> str:
    if link is None:
        return "forward_not_configured"
    if not link["is_reachable"] or not link["supports_media"]:
        return "forward_unreachable"
    if not link["grants_media_generate"]:
        return "forward_forbidden"
    return "ready"
