"""What Settings > Media generation shows about the on-device check (MGNB-C-012, MGNB-C-105, MGNB-C-106).

Input on a device that runs its own jobs: {"device": "media_host", "judging_wanted": bool,
"classifier": "available" | "unavailable", "backlog": count of pending items for which judging is wanted}.
Input on a forwarding device: {"device": "forwarding", "machine": the media host's machine name,
"host_reachable": bool, "host": the media host's own input, as above}.
Output: {"line": string key of the state line, "state": string key of the state, "count": whole number or null,
"machine": machine name or null, "help": string key of the switch's help}.

A media host shows off while judging is not wanted, unavailable when its classifier cannot run, checking with the
backlog count while items are left, and ready otherwise. A forwarding device shows its host's state, or unreachable.
The spec does not order unavailable against checking when an unavailable classifier still has a backlog, so no
vector case sets both; the precedence below is this reference's only.
"""


def evaluate(device: dict) -> dict:
    if device["device"] == "forwarding":
        return forwarding_view(device)
    state, count = host_state(device)
    return {"line": "mgnb.settings.classifier_state", "state": state, "count": count, "machine": None,
            "help": "mgnb.settings.blur_help"}


def forwarding_view(device: dict) -> dict:
    state, count = host_state(device["host"]) if device["host_reachable"] else ("mgnb.state.unreachable", None)
    return {"line": "mgnb.settings.classifier_state_host", "state": state, "count": count,
            "machine": device["machine"], "help": "mgnb.settings.blur_help_forwarded"}


def host_state(host: dict) -> tuple[str, int | None]:
    if not host["judging_wanted"]:
        return "mgnb.state.off", None
    if host["classifier"] == "unavailable":
        return "mgnb.state.unavailable", None
    if host["backlog"] > 0:
        return "mgnb.state.checking", host["backlog"]
    return "mgnb.state.ready", None
