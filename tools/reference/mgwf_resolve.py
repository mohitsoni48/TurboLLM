"""A submission resolved against its workflow (MGWF-C-106): which workflow, whether it may run, and the values written
into the copy of its graph (MGWF-C-012, MGWF-C-045, MGWF-C-051, MGWF-C-064, MGWF-C-065).

Input: {"workflows": [{"id", "mode", "kind", "name", "version", "readiness", "graph": fixture name,
                       "mapping": {field: targets}, "ranges": {"seed": [min, max], "steps": [min, max]},
                       "defaults": {"steps": n}}],
        "active": {mode: workflow ID}, "request": {"mode", "workflow", "prompt", "negative_prompt",
        "input_image_name" (the name ComfyUI gave the upload), "seed", "steps", "width", ...},
        "random_seed": what the injected random source returns}.
For a default, "version" and "readiness" are those of the version in effect (mgwf_version_in_effect).
Size and length values are resolved by mgwf_size and mgwf_frames; here only their support is judged.
Output: {"workflow", "version", "ignored": [fields], "seed", "steps", "writes": {"node/input": value}} or
        {"refused": [{"field", "rule", "params"}]}.
"""
from mgwf_spec_tables import FIELDS

NOT_RUNNABLE = ("models_missing", "nodes_missing", "invalid")
OUT_OF_RANGE = "mgwf.rule.out_of_workflow_range"


def evaluate(case: dict) -> dict:
    request = case["request"]
    workflow = pick_workflow(case["workflows"], case["active"], request)
    if workflow is None:
        return refusal("workflow", "mgwf.rule.workflow_unknown", mode=request["mode"])
    if workflow["readiness"] in NOT_RUNNABLE:
        return refusal("workflow", "mgwf.rule.workflow_not_ready", readiness=workflow["readiness"])
    problems = [problem for field in ("seed", "steps") for problem in range_problems(workflow, request, field)]
    if problems:
        return {"refused": problems}
    return resolved(workflow, request, case["random_seed"])


def pick_workflow(workflows: list[dict], active: dict, request: dict) -> dict | None:
    by_id = {workflow["id"]: workflow for workflow in workflows}
    if request.get("workflow") is not None:
        named = by_id.get(request["workflow"])
        return named if named and named["mode"] == request["mode"] else None
    chosen = by_id.get(active.get(request["mode"]))
    if chosen and chosen["mode"] == request["mode"]:
        return chosen
    return next(w for w in workflows if w["mode"] == request["mode"] and w["kind"] == "default")


def range_problems(workflow: dict, request: dict, field: str) -> list[dict]:
    value = request.get(field)
    if value is None or not workflow["mapping"].get(field):
        return []
    low, high = workflow["ranges"][field]
    if low <= value <= high:
        return []
    return [{"field": field, "rule": OUT_OF_RANGE, "params": {"min": low, "max": high, "workflow": workflow["name"]}}]


def resolved(workflow: dict, request: dict, random_seed: int) -> dict:
    mapping = workflow["mapping"]
    values = {"prompt": request["prompt"], "negative_prompt": request.get("negative_prompt") or "",
              "input_image": request.get("input_image_name"),
              "seed": request["seed"] if request.get("seed") is not None else drawn_seed(workflow, random_seed),
              "steps": request["steps"] if request.get("steps") is not None else workflow["defaults"].get("steps")}
    writes = {}
    for field in ("prompt", "negative_prompt", "input_image", "seed", "steps"):
        for node_id, name in mapping.get(field, []):
            writes[f"{node_id}/{name}"] = values[field]
    ignored = [field for field in FIELDS if request.get(field) not in (None, "") and not mapping.get(field)]
    return {"workflow": workflow["id"], "version": workflow["version"], "ignored": ignored,
            "seed": values["seed"] if mapping.get("seed") else None,
            "steps": values["steps"] if mapping.get("steps") else None, "writes": writes}


def drawn_seed(workflow: dict, random_seed: int) -> int:
    low, high = workflow["ranges"]["seed"]
    if not low <= random_seed <= high:
        raise ValueError(f"the injected random seed {random_seed} is outside the workflow's seed range")
    return random_seed


def refusal(field: str, rule: str, **params) -> dict:
    return {"refused": [{"field": field, "rule": rule, "params": params}]}
