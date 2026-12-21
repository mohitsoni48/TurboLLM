"""Access rules of MGEN-C-070, MGEN-C-071 and MGEN-C-111 for job, media and settings routes.

Input: {"credential": {"kind": "owner" | "remote" | "link", "grant": null | [capabilities], "identity"},
        "action": "submit" | "cancel" | "status" | "subscribe" | "media_read" | "media_list" | "media_delete"
                  | "media_register" | "summary" | "media_notice" | "settings_write",
        "record_identity": the submitting identity of the job or media addressed, or absent}.
Output: {"result": "allowed" | "permission_denied" | "not_found", "capability": the missing one or null}.
A credential with no grant is an owner key and is allowed; the capability check runs before record filtering.
For "media_notice", "not_found" means the notice is not delivered to that subscriber (MGEN-C-057).
"""
SETTINGS_ACTIONS = {"settings_write"}


def evaluate(request: dict) -> dict:
    credential = request["credential"]
    needed = "config:write" if request["action"] in SETTINGS_ACTIONS else "media:generate"
    grant = credential.get("grant")
    if grant is not None and needed not in grant:
        return {"result": "permission_denied", "capability": needed}
    if is_hidden_from(credential, request.get("record_identity")):
        return {"result": "not_found", "capability": None}
    return {"result": "allowed", "capability": None}


def is_hidden_from(credential: dict, record_identity: str | None) -> bool:
    return credential["kind"] == "link" and record_identity is not None and record_identity != credential["identity"]
