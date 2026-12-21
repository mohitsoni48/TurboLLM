"""Whether an imported workflow file is kept, or refused with which message (MGWF-C-041, MGWF-C-042, MGWF-C-104).

Input, one file given as one of:
  {"graph": name}                  a graph fixture under fixtures/graphs
  {"file": name}                   a fixture under fixtures/ (editor-format.json, truncated.json)
  {"text": "..."}                  the file's text
  {"generated_nodes": n}           a valid chain graph of n nodes
  any of the above plus {"padded_to_bytes": n}: the same content padded with spaces to n bytes
Output: {"result": "accepted", "nodes": count} or {"result": "refused", "message": string key, "params": {...}}.

Checks run in this order: size before the file is read whole, JSON, editor format (top-level nodes and links lists),
API shape (every entry a node type string and an inputs object), node count, links to existing nodes.
"""
import json

from mgwf_fixtures import as_json, chain_graph
from mgwf_graph import FIXTURES, is_link
from mgwf_spec_tables import number


def evaluate(case: dict) -> dict:
    content = file_content(case)
    size = case.get("padded_to_bytes", len(content))
    if size > number("mgwf.import.max_bytes"):
        return refused("too_large", max=number("mgwf.import.max_bytes"))
    try:
        graph = json.loads(content)
    except ValueError:
        return refused("not_json")
    return check_graph(graph)


def file_content(case: dict) -> bytes:
    if "graph" in case:
        return (FIXTURES / "graphs" / case["graph"]).read_bytes()
    if "file" in case:
        return (FIXTURES / case["file"]).read_bytes()
    if "generated_nodes" in case:
        return as_json(chain_graph(case["generated_nodes"]))
    return case["text"].encode("utf-8")


def check_graph(graph) -> dict:
    if isinstance(graph, dict) and isinstance(graph.get("nodes"), list) and isinstance(graph.get("links"), list):
        return refused("ui_format")
    if not is_api_graph(graph):
        return refused("not_a_graph")
    if len(graph) > number("mgwf.import.max_nodes"):
        return refused("too_many_nodes", max=number("mgwf.import.max_nodes"))
    for node_id, node in graph.items():
        for value in node["inputs"].values():
            if is_link(value) and value[0] not in graph:
                return refused("broken_link", node=node_id, target=value[0])
    return {"result": "accepted", "nodes": len(graph)}


def is_api_graph(graph) -> bool:
    return (isinstance(graph, dict) and bool(graph)
            and all(isinstance(node, dict) and isinstance(node.get("class_type"), str)
                    and isinstance(node.get("inputs"), dict) for node in graph.values()))


def refused(reason: str, **params) -> dict:
    return {"result": "refused", "message": f"mgwf.import.error.{reason}", "params": params}
