"""ComfyUI API-format graphs as the workflows references read them (MGWF-C-104, MGWF-C-105).

A graph is an object of node ID to {"class_type": str, "inputs": {...}}. An input value that is a two-element list of
a node ID string and an output index is a link; anything else is a literal the file holds.
"""
import json
from pathlib import Path

FIXTURES = Path(__file__).resolve().parents[2] / "specs" / "media-generation" / "workflows" / "validation" / "fixtures"
LOADER_FOLDERS = {
    ("CheckpointLoaderSimple", "ckpt_name"): "checkpoints",
    ("UNETLoader", "unet_name"): "diffusion_models",
    ("CLIPLoader", "clip_name"): "text_encoders",
    ("VAELoader", "vae_name"): "vae",
    ("CLIPVisionLoader", "clip_name"): "clip_vision",
    ("LoraLoader", "lora_name"): "loras",
}


def load_graph(name: str) -> dict:
    return json.loads((FIXTURES / "graphs" / name).read_text(encoding="utf-8"))


def load_listing() -> dict:
    return json.loads((FIXTURES / "object-info.json").read_text(encoding="utf-8"))


def is_link(value) -> bool:
    return (isinstance(value, list) and len(value) == 2 and isinstance(value[0], str)
            and isinstance(value[1], int) and not isinstance(value[1], bool))


def is_whole_number(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def node_order(node_id: str) -> tuple:
    return (0, int(node_id), "") if node_id.isdigit() else (1, 0, node_id)


def sorted_targets(targets) -> list[list[str]]:
    return [[node_id, name] for node_id, name in sorted(set(map(tuple, targets)),
                                                        key=lambda t: (node_order(t[0]), t[1]))]


def inputs_of(graph: dict, node_id: str) -> dict:
    return graph[node_id]["inputs"]


def linked_node(graph: dict, node_id: str, name: str) -> str | None:
    value = inputs_of(graph, node_id).get(name)
    return value[0] if is_link(value) and value[0] in graph else None


def has_target(graph: dict, target: list[str]) -> bool:
    node_id, name = target
    return node_id in graph and name in inputs_of(graph, node_id)
