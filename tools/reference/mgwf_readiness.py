"""A workflow's readiness against ComfyUI's node definition listing (MGWF-C-010, MGWF-C-103).

Input: {"graph": fixture name, "backend_ready": bool, "available_models": {folder kind: [file names ComfyUI lists]},
        "missing_node_types": [types absent from the listing], "manifest_models": [{"name", "folder_kind"}] or []}.
The listing is fixtures/object-info.json without the missing types, each loader input's options being the files
available in its folder kind.
Output: {"readiness", "missing_nodes": [types], "missing_models": [{"name", "folder_kind"}], "reason": key or null};
an invalid workflow's output has no "missing_models", since whether it also lists missing files is not specified.

not_checked while the backend is not ready; else nodes_missing when a node type is not listed (missing model files of
listed loaders are still named); else invalid when no listed output node is present; else models_missing; else ready.
"""
from mgwf_graph import LOADER_FOLDERS, inputs_of, load_graph, load_listing


def evaluate(case: dict) -> dict:
    if not case["backend_ready"]:
        return outcome("not_checked")
    graph = load_graph(case["graph"])
    listing = {name: d for name, d in load_listing().items() if name not in case["missing_node_types"]}
    missing_nodes = sorted({node["class_type"] for node in graph.values() if node["class_type"] not in listing})
    missing_models = absent_models(graph, listing, case["available_models"], case["manifest_models"])
    if missing_nodes:
        return outcome("nodes_missing", missing_nodes, missing_models)
    if not any(listing[node["class_type"]].get("output_node") for node in graph.values()):
        return {"readiness": "invalid", "missing_nodes": [], "reason": "mgwf.import.error.no_output"}
    if missing_models:
        return outcome("models_missing", [], missing_models)
    return outcome("ready")


def absent_models(graph: dict, listing: dict, available: dict, manifest_models: list[dict]) -> list[dict]:
    manifest_folders = {model["name"]: model["folder_kind"] for model in manifest_models}
    missing = {}
    for node_id, node in graph.items():
        if node["class_type"] not in listing:
            continue
        for (loader, input_name), folder in LOADER_FOLDERS.items():
            file_name = inputs_of(graph, node_id).get(input_name)
            if loader == node["class_type"] and isinstance(file_name, str) and file_name not in available.get(folder, []):
                missing[file_name] = manifest_folders.get(file_name, folder)
    return [{"name": name, "folder_kind": folder} for name, folder in sorted(missing.items())]


def outcome(readiness: str, missing_nodes=(), missing_models=()) -> dict:
    return {"readiness": readiness, "missing_nodes": list(missing_nodes), "missing_models": list(missing_models),
            "reason": None}
