"""What one mode card of the Workflows section shows, and where (MGWF-C-074, MGWF-C-112).

Input: {"may_write": bool, "mode": {"active": workflow ID, "workflows": [{"id", "kind": "default" | "imported", "name",
        "version", "readiness": {"state", "missing_models": [{"name", "folder_kind"}], "missing_nodes": [types],
        "reason": key or null}, "waiting": {"version", "readiness"} or null}, ...]}}.
        A default's "version" and "readiness" are those of the version in effect; "waiting" is a newer version still
        waiting for its models (MGWF-C-005).
Output: {"header": {"badge": readiness state, "recheck": bool},
         "body": [{"part": "waiting_version", "version"} | {"part": "missing_nodes", "nodes"} |
                  {"part": "missing_models", "files"}],
         "items": [{"name", "version", "badges": ["default", "active"], "readiness": state or null}]}.

The header badge is the only place the card's readiness state is shown: the readiness of the active workflow's version
in effect. Check again sits in the header where the viewer may write. The body lists only what the card's state needs,
never the state again: a default's waiting version (once) with the model files it still needs, then the missing node
types and model files of the active workflow when that is not the waiting default. Each item shows its version once
(rendered through `string:mgwf.row.version`), its badges, and its own readiness only when it is not the active one and
not ready.
"""


def evaluate(case: dict) -> dict:
    mode = case["mode"]
    active = active_workflow(mode)
    return {"header": {"badge": active["readiness"]["state"], "recheck": case["may_write"]},
            "body": body_parts(mode, active),
            "items": [item(workflow, workflow["id"] == mode["active"]) for workflow in mode["workflows"]]}


def active_workflow(mode: dict) -> dict:
    matching = [workflow for workflow in mode["workflows"] if workflow["id"] == mode["active"]]
    if len(matching) != 1:
        raise ValueError(f"the active workflow {mode['active']} is not exactly one of the mode's workflows")
    return matching[0]


def body_parts(mode: dict, active: dict) -> list[dict]:
    parts = []
    for workflow in mode["workflows"]:
        if workflow.get("waiting"):
            parts.append({"part": "waiting_version", "version": workflow["waiting"]["version"]})
            parts += missing_parts(workflow["waiting"]["readiness"])
    if not active.get("waiting"):
        parts += missing_parts(active["readiness"])
    return parts


def missing_parts(readiness: dict) -> list[dict]:
    parts = []
    if readiness["state"] == "nodes_missing":
        parts.append({"part": "missing_nodes", "nodes": readiness["missing_nodes"]})
    if readiness["state"] in ("nodes_missing", "models_missing") and readiness["missing_models"]:
        parts.append({"part": "missing_models", "files": readiness["missing_models"]})
    return parts


def item(workflow: dict, is_active: bool) -> dict:
    badges = (["default"] if workflow["kind"] == "default" else []) + (["active"] if is_active else [])
    state = workflow["readiness"]["state"]
    return {"name": workflow["name"], "version": workflow["version"], "badges": badges,
            "readiness": None if is_active or state == "ready" else state}
