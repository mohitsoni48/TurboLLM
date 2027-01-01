"""Who may read workflow capabilities and who may change workflows and model files (MGWF-C-070, MGWF-C-109).

Input: {"credential": "owner" (a remote-access credential with no grant) | "remote" | "link", "grant": [capabilities]
        or null, "action": "read_capabilities" or one of the write actions below}.
Output: {"result": "allowed"} or {"result": "refused", "capability": the missing capability, or null for a linked
         device, whose route offers no write at all}; a read without `media:generate` is refused with category
         permission_denied.
"""
WRITES = ("import", "edit", "replace", "delete", "choose_active", "download_start", "download_pause",
          "download_resume", "download_cancel", "remove_models")


def evaluate(case: dict) -> dict:
    grant, action = case["grant"], case["action"]
    if action == "read_capabilities":
        if grant is None or "media:generate" in grant:
            return {"result": "allowed"}
        return {"result": "refused", "category": "permission_denied", "capability": "media:generate"}
    if action not in WRITES:
        raise ValueError(f"unknown action {action!r}")
    if case["credential"] == "link":
        return {"result": "refused", "capability": None}
    if grant is None or "config:write" in grant:
        return {"result": "allowed"}
    return {"result": "refused", "capability": "config:write"}
