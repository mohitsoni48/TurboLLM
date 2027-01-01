"""The credential read's answer (CHEF-C-090, CHEF-C-109), the configuration access the page takes from it
(CHEF-C-091), and what the Workflows section and the Downloads panel's media model rows offer with it.

Two inputs:
- the page: {"credential_read": "pending" | "failed" | {"capabilities": [names]}, "settings_read": "ok" | "refused" |
  "failed" (ignored: access no longer depends on it), "device": "media_host" | "forwarding"}.
  Output: {"config_access": "unknown" | "write" | "none", "workflows": "unknown" | "write" | "read",
  "media_model_row_actions": bool}.
- the daemon: {"caller": {"kind": one of CALLER_KINDS, "grant": [names] for a remote token}, "defined": [every
  capability the daemon defines]}. A remote token on the ingress is answered its grant's list, whatever it holds;
  every other admitted caller is held to no grant and is answered every defined capability; a caller with no valid
  credential is refused as on other /api/v1/ routes.
  Output: {"answer": "refused_as_other_routes"} or {"answer": {"capabilities": [names]}}.
"""
ALL_CAPABILITIES = {"host_page", "identity_login", "lan_key_without_grant", "open_lan_peer"}
REFUSED = {"no_credential", "revoked_token"}
CALLER_KINDS = ALL_CAPABILITIES | REFUSED | {"remote_token"}


def evaluate(case: dict) -> dict:
    if "caller" in case:
        return {"answer": whoami(case["caller"], case["defined"])}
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


def whoami(caller: dict, defined: list):
    kind = caller["kind"]
    if kind not in CALLER_KINDS:
        raise ValueError(f"unknown caller kind {kind!r}")
    if kind in REFUSED:
        return "refused_as_other_routes"
    return {"capabilities": list(caller["grant"]) if kind == "remote_token" else list(defined)}
