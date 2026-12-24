"""Whether a mapping may be saved, and every problem when not (MGWF-C-044, MGWF-C-047, MGWF-C-105).

Input: {"graph": fixture name, "mode": mode, "mapping": {field: [[node ID, input name], ...]} (absent or empty is
        unmapped), "listing": true when ComfyUI's node definition listing (fixtures/object-info.json) is available}.
Output: {"problems": [...]} in field order, empty when the mapping can be saved. A problem is
  {"problem": "required", "field"}                     prompt, or input image in an image mode, unmapped
  {"problem": "image_in_text_mode", "field": "input_image"}
  {"problem": "missing_target", "field", "node", "input"}   the target is not in the graph (a replaced file)
  {"problem": "type", "field", "node", "input", "takes"}    the target takes text, whole_number, image or other
Target kinds come from the listing when it describes the node, else from the literal the file holds.
"""
from mgwf_graph import has_target, inputs_of, is_whole_number, load_graph, load_listing
from mgwf_spec_tables import FIELDS, INPUT_IMAGE_MODES

FIELD_KINDS = {"prompt": "text", "negative_prompt": "text", "input_image": "image", "width": "whole_number",
               "height": "whole_number", "length": "whole_number", "seed": "whole_number", "steps": "whole_number"}
LISTING_KINDS = {"STRING": "text", "INT": "whole_number"}


def evaluate(case: dict) -> dict:
    graph = load_graph(case["graph"])
    listing = load_listing() if case["listing"] else {}
    mapping = {field: case["mapping"].get(field, []) for field in FIELDS}
    problems = []
    for field in FIELDS:
        problems += mode_problems(field, mapping[field], case["mode"])
        problems += target_problems(field, mapping[field], graph, listing)
    return {"problems": problems}


def mode_problems(field: str, targets: list, mode: str) -> list[dict]:
    is_image_mode = mode in INPUT_IMAGE_MODES
    if not targets and (field == "prompt" or (field == "input_image" and is_image_mode)):
        return [{"problem": "required", "field": field}]
    if targets and field == "input_image" and not is_image_mode:
        return [{"problem": "image_in_text_mode", "field": field}]
    return []


def target_problems(field: str, targets: list, graph: dict, listing: dict) -> list[dict]:
    problems = []
    for node_id, name in targets:
        if not has_target(graph, [node_id, name]):
            problems.append({"problem": "missing_target", "field": field, "node": node_id, "input": name})
            continue
        takes = target_kind(graph, listing, node_id, name)
        if takes != FIELD_KINDS[field]:
            problems.append({"problem": "type", "field": field, "node": node_id, "input": name, "takes": takes})
    return problems


def target_kind(graph: dict, listing: dict, node_id: str, name: str) -> str:
    definition = listing.get(graph[node_id]["class_type"])
    if definition:
        inputs = {**definition["input"].get("required", {}), **definition["input"].get("optional", {})}
        if name in inputs:
            return listed_kind(inputs[name])
    value = inputs_of(graph, node_id)[name]
    if isinstance(value, str):
        return "text"
    return "whole_number" if is_whole_number(value) else "other"


def listed_kind(spec: list) -> str:
    kind, options = spec[0], (spec[1] if len(spec) > 1 else {})
    if isinstance(kind, list):
        return "image" if options.get("image_upload") else "other"
    return LISTING_KINDS.get(kind, "other")
