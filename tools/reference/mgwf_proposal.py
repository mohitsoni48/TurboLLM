"""The mapping TurboLLM proposes for an imported graph (MGWF-C-043, MGWF-C-105).

Input: {"graph": fixture name under fixtures/graphs, "mode": one of the four modes}.
Output: {"mapping": {field: [[node ID, input name], ...]}} for each of the eight fields; an empty list is unmapped.

The walk starts at the samplers (nodes with linked positive and negative inputs):
  prompt / negative prompt: the text encoders reached upstream from the sampler's positive / negative input. Through a
      node that carries the same conditioning input name (for example a video conditioning node with positive and
      negative inputs) only that input is followed, so the positive walk never reaches the negative encoder.
  seed / steps: the sampler's seed or noise seed, and steps, where the file holds a whole number.
  width / height / length: the first node upstream of the sampler's latent input that holds whole-number width and
      height; its length or frame count input is length.
  input image: in an image mode, each loader whose image input holds a file name.
Every candidate is proposed; a field with none is unmapped.
"""
from mgwf_graph import inputs_of, is_link, is_whole_number, linked_node, load_graph, sorted_targets
from mgwf_spec_tables import FIELDS, INPUT_IMAGE_MODES

TEXT_INPUTS = ("text", "prompt")
LATENT_INPUTS = ("latent_image", "samples")
LENGTH_INPUTS = ("length", "frame_count")


def evaluate(case: dict) -> dict:
    return {"mapping": propose(load_graph(case["graph"]), case["mode"])}


def propose(graph: dict, mode: str) -> dict:
    found = {field: [] for field in FIELDS}
    for sampler in samplers(graph):
        found["prompt"] += encoders_reaching(graph, sampler, "positive")
        found["negative_prompt"] += encoders_reaching(graph, sampler, "negative")
        found["seed"] += literal_targets(graph, sampler, ("seed", "noise_seed"))
        found["steps"] += literal_targets(graph, sampler, ("steps",))
        size_node = size_node_feeding(graph, sampler)
        if size_node:
            found["width"].append([size_node, "width"])
            found["height"].append([size_node, "height"])
            found["length"] += literal_targets(graph, size_node, LENGTH_INPUTS)
    if mode in INPUT_IMAGE_MODES:
        found["input_image"] = [[node_id, "image"] for node_id in graph
                                if isinstance(inputs_of(graph, node_id).get("image"), str)]
    return {field: sorted_targets(targets) for field, targets in found.items()}


def samplers(graph: dict) -> list[str]:
    return [node_id for node_id in graph
            if is_link(inputs_of(graph, node_id).get("positive")) and is_link(inputs_of(graph, node_id).get("negative"))]


def encoders_reaching(graph: dict, sampler: str, conditioning: str) -> list[list[str]]:
    targets, seen = [], set()
    pending = [linked_node(graph, sampler, conditioning)]
    while pending:
        node_id = pending.pop()
        if node_id is None or node_id in seen:
            continue
        seen.add(node_id)
        text_inputs = [name for name in TEXT_INPUTS if isinstance(inputs_of(graph, node_id).get(name), str)]
        if text_inputs:
            targets += [[node_id, name] for name in text_inputs]
        elif is_link(inputs_of(graph, node_id).get(conditioning)):
            pending.append(linked_node(graph, node_id, conditioning))
        else:
            pending += [linked_node(graph, node_id, name) for name, value in inputs_of(graph, node_id).items()
                        if is_link(value)]
    return targets


def literal_targets(graph: dict, node_id: str, names: tuple[str, ...]) -> list[list[str]]:
    return [[node_id, name] for name in names if is_whole_number(inputs_of(graph, node_id).get(name))]


def size_node_feeding(graph: dict, sampler: str) -> str | None:
    node_id, seen = linked_node(graph, sampler, "latent_image"), set()
    while node_id is not None and node_id not in seen:
        seen.add(node_id)
        inputs = inputs_of(graph, node_id)
        if is_whole_number(inputs.get("width")) and is_whole_number(inputs.get("height")):
            return node_id
        node_id = next((linked_node(graph, node_id, name) for name in LATENT_INPUTS if is_link(inputs.get(name))), None)
    return None
