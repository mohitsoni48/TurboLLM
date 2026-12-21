"""Access rules of MGEN-C-070, MGEN-C-071 and MGEN-C-111 for job, media and settings routes.

Input: {"credential": {"kind": "owner" | "remote" | "link", "grant": null | [capabilities], "identity"},
        "action": "submit" | "cancel" | "status" | "subscribe" | "media_read" | "media_list" | "media_delete"
                  | "media_register" | "summary" | "media_notice" | "settings_write" | "start_settings_write",
        "record_identity": the submitting identity of the job or media addressed, or absent,
        "from_this_computer": whether the client is on this computer (loopback), for "start_settings_write"}.
Output: {"result": "allowed" | "permission_denied" | "not_found" | "local_only", "capability": the missing one or
null}. A change of the ComfyUI start command or working folder runs a program on this computer, so it is accepted
only from a client on this computer, whatever the credential's grant (MGEN-C-003, MGEN-C-111).
A credential with no grant is an owner key and is allowed; the capability check runs before record filtering.
For "media_notice", "not_found" means the notice is not delivered to that subscriber (MGEN-C-057).
"""
SETTINGS_ACTIONS = {"settings_write"}


def evaluate(request: dict) -> dict:
    if request["action"] == "start_settings_write":
        return start_settings_write(request)
    return capability_check(request)


def start_settings_write(request: dict) -> dict:
    if request["from_this_computer"]:
        return {"result": "allowed", "capability": None}
    return {"result": "local_only", "capability": None}


def capability_check(request: dict) -> dict:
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
