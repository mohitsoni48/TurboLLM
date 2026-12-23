"""Configuration access the page takes from its credential read (CHEF-C-091, CHEF-C-109), and what the Workflows
section and the Downloads panel's media model rows offer with it.

Input: {"credential_read": "pending" | "failed" | {"capabilities": [names]}, "settings_read": "ok" | "refused" |
"failed" (ignored: access no longer depends on it), "device": "media_host" | "forwarding"}.
Output: {"config_access": "unknown" | "write" | "none", "workflows": "unknown" | "write" | "read",
"media_model_row_actions": bool}.
"""


def evaluate(case: dict) -> dict:
    access = config_access(case["credential_read"])
    return {"config_access": access, "workflows": workflows(access, case["device"]),
            "media_model_row_actions": access == "write"}


def config_access(read) -> str:
    if read == "pending":
        return "unknown"
    if read == "failed":
        return "none"
    return "write" if "config:write" in read["capabilities"] else "none"


def workflows(access: str, device: str) -> str:
    if access == "unknown":
        return "unknown"
    return "write" if access == "write" and device == "media_host" else "read"
