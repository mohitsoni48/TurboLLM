"""Whether every entry of a manifest states its model's native size and follows it (MGWF-C-066, MGWF-C-102).

Input: {"manifest": a fixture manifest name, "changes": [{"mode", "set": {"native" | "presets" | "graph_size": value}}]}.
        A change replaces the entry's "native" ({"width", "height"} or null) or "presets" ([{"name", "width",
        "height", "default"}]), or writes "graph_size" ([width, height]) into the entry's width and height targets, so
        a case can break one rule of a committed manifest.
Output: {"problems": [{"mode", "problem"}]} in manifest order, where problem is one of
        "no_native_size"                every entry states its model's native width and height (MGWF-C-066.1)
        "presets_not_native"            an image-mode entry's presets, default included, follow its native size by the
                                        rule of MGWF-C-066 (MGWF-C-066.4)
        "graph_size_not_default_preset" an image-mode entry's graph holds its default preset's size at its width and
                                        height targets (MGWF-C-066.5)
"""
import copy
import json

from mgwf_graph import FIXTURES
from mgwf_presets import native_presets
from mgwf_spec_tables import VIDEO_MODES, number, side_range


def evaluate(case: dict) -> dict:
    manifest = json.loads((FIXTURES / case["manifest"]).read_text(encoding="utf-8"))
    entries = [changed(entry, case["changes"]) for entry in manifest["defaults"]]
    return {"problems": [{"mode": mode_of(entry), "problem": problem}
                         for entry in entries for problem in problems_of(entry)]}


def mode_of(entry: dict) -> str:
    return entry["id"].removeprefix("default.")


def changed(entry: dict, changes: list[dict]) -> dict:
    result = copy.deepcopy(entry)
    for change in changes:
        if change["mode"] != mode_of(entry):
            continue
        for key, value in change["set"].items():
            if key == "graph_size":
                write_size(result, value)
            else:
                result[key] = value
    return result


def write_size(entry: dict, size: list[int]) -> None:
    for field, value in zip(("width", "height"), size):
        for node_id, name in entry["mapping"].get(field, []):
            entry["graph"][node_id]["inputs"][name] = value


def problems_of(entry: dict) -> list[str]:
    native = entry.get("native")
    if not native:
        return ["no_native_size"]
    if mode_of(entry) in VIDEO_MODES:
        return []
    problems = []
    if entry.get("presets") != expected_presets(mode_of(entry), [native["width"], native["height"]]):
        problems.append("presets_not_native")
    if graph_size(entry) != default_preset_size(entry):
        problems.append("graph_size_not_default_preset")
    return problems


def expected_presets(mode: str, native: list[int]) -> list[dict]:
    bounds = list(side_range(mode))
    rule = native_presets(native, {"width": bounds, "height": bounds, "multiple": number("mgwf.size.multiple")})
    return [{"name": preset["name"], "width": preset["size"][0], "height": preset["size"][1],
             "default": preset["name"] == "square"} for preset in rule]


def graph_size(entry: dict) -> list | None:
    """The size the graph holds at the first width and height targets, or None when either side is not mapped."""
    sides = []
    for field in ("width", "height"):
        targets = entry["mapping"].get(field, [])
        if not targets:
            return None
        node_id, name = targets[0]
        sides.append(entry["graph"][node_id]["inputs"][name])
    return sides


def default_preset_size(entry: dict) -> list[int] | None:
    defaults = [preset for preset in entry.get("presets") or [] if preset.get("default")]
    return [defaults[0]["width"], defaults[0]["height"]] if len(defaults) == 1 else None
