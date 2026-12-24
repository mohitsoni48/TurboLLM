#!/usr/bin/env python3
"""Generates the layout goldens of Settings > Media generation > Workflows (MGWF-C-074, MGWF-C-112) from fixtures,
never from a build.

Usage:
    python3 -B tools/reference/mgwf_golden.py          write the layout goldens and SOURCE.json
    python3 -B tools/reference/mgwf_golden.py --check  fail if any written file differs from what this produces

The spec fixes no pixel sizes for this section: it requires the section to look like the other Settings sections. So
each golden is a layout golden, a pure function of its fixture, the spec's strings and the capture's axes. It lists
what every card shows and where (from mgwf_card_view), and the geometry relations the capture must hold against the
sibling Settings elements, each within TOLERANCE_PX:

  same_text_style   subject and reference have equal computed font size, font weight, colour, letter case and spacing
  same_button_style subject and reference have equal computed height, font, text colour, background and border
  at_end_of         subject's right edge is at the container's right content edge
  centred_on        subject's vertical centre equals the reference's vertical centre
  follows           in the container's reading order the subject comes right after the reference, nothing between
  inside            subject's box lies inside the container's box
  above             subject's bottom edge is above the reference's top edge
  gap_equals        the vertical space from `upper`'s bottom to `lower`'s top equals the reference gap, measured on the
                    same capture as the space between two consecutive cards of `settings.content` in Settings > General
  fully_visible     subject's box lies inside the viewport and its parent card, its text is not cut (its content width
                    does not exceed its box), and no other listed subject overlaps it
  no_horizontal_scroll  the document is no wider than the viewport

Outputs (specs/media-generation/workflows/validation/goldens/):
  <state>-<width>-<theme>.layout.json   for state in all-ready and mixed, widths 1440, 820 and 390, light and dark
  SOURCE.json                           this generator's hash, the fixtures' hashes and every output hash
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

import mgwf_card_view
from mgwf_graph import FIXTURES
from mgwf_spec_tables import text

GOLDENS = FIXTURES.parent / "goldens"
STATES = {"all-ready": "cards-all-ready.json", "mixed": "cards-mixed.json"}
WIDTHS = (1440, 820, 390)
HEIGHT = 900
THEMES = ("light", "dark")
MODES = ("text_to_image", "text_to_video", "image_to_image", "image_to_video")
HEADING_STYLE_WIDTHS = (1440, 820)
NARROW_WIDTH = 390
TOLERANCE_PX = 1
SECTION_ABOVE = "mgen.settings.section"
SIBLING_HEADING = "mgen.settings.heading"
SIBLING_SECONDARY_BUTTON = "settings.advanced.restart"
SIBLING_CARD_GAP = "settings.content"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the Workflows section layout goldens")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    wanted = golden_files()
    if args.check:
        return report_drift(wanted)
    GOLDENS.mkdir(parents=True, exist_ok=True)
    for name, content in wanted.items():
        (GOLDENS / name).write_bytes(content)
    print(f"wrote {len(wanted)} files to {GOLDENS}")
    return 0


def golden_files() -> dict[str, bytes]:
    files = {}
    for state, fixture in STATES.items():
        section = json.loads((FIXTURES / fixture).read_text(encoding="utf-8"))
        for width in WIDTHS:
            for theme in THEMES:
                files[f"{state}-{width}-{theme}.layout.json"] = as_json(layout(state, fixture, section, width, theme))
    files["SOURCE.json"] = as_json({
        "generator": "tools/reference/mgwf_golden.py",
        "generator_sha256": sha256(Path(__file__).read_bytes()),
        "card_view_sha256": sha256(Path(mgwf_card_view.__file__).read_bytes()),
        "fixtures": {fixture: sha256((FIXTURES / fixture).read_bytes()) for fixture in STATES.values()},
        "outputs": {name: sha256(content) for name, content in sorted(files.items())},
    })
    return files


def report_drift(wanted: dict[str, bytes]) -> int:
    drifted = [name for name, content in wanted.items()
               if not (GOLDENS / name).exists() or (GOLDENS / name).read_bytes() != content]
    for name in drifted:
        print(f"golden differs from its generator: {name}", file=sys.stderr)
    return 1 if drifted else 0


def layout(state: str, fixture: str, section: dict, width: int, theme: str) -> dict:
    return {
        "capture": f"{state}-{width}-{theme}",
        "fixture": f"fixtures/{fixture}",
        "screen": "Settings > Media generation",
        "viewport": {"width": width, "height": HEIGHT, "device_pixel_ratio": 1},
        "theme": theme,
        "tolerance_px": TOLERANCE_PX,
        "section_header": {"heading": {"id": "mgwf.section.heading", "text": text("mgwf.settings.title")},
                           "action": {"id": "mgwf.import.action", "text": text("mgwf.import.action")}
                           if section["may_write"] else None},
        "cards": [card(mode, section) for mode in MODES],
        "relations": relations(width, section["may_write"]),
    }


def card(mode: str, section: dict) -> dict:
    view = mgwf_card_view.evaluate({"may_write": section["may_write"], "mode": section["modes"][mode]})
    badge = badge_text(section["modes"][mode])
    return {
        "id": f"mgwf.row.{mode}",
        "header": {"id": "mgwf.row.header", "title": text(f"mgwf.mode.{mode}"),
                   "badge": {"id": "mgwf.row.readiness", "state": view["header"]["badge"], "text": badge},
                   "recheck": {"id": "mgwf.row.recheck", "text": text("mgwf.action.recheck")}
                   if view["header"]["recheck"] else None},
        "accessible_name_includes": [text(f"mgwf.mode.{mode}"), badge],
        "body": [body_text(part) for part in view["body"]],
        "items": [item_text(item) for item in view["items"]],
        "text_occurrences": {badge: 1},
        "labelled_versions_only": True,
    }


def badge_text(mode: dict) -> str:
    active = next(workflow for workflow in mode["workflows"] if workflow["id"] == mode["active"])
    return readiness_text(active["readiness"])


def readiness_text(readiness: dict) -> str:
    state = readiness["state"]
    if state == "models_missing":
        return text("mgwf.readiness.models_missing", count=len(readiness["missing_models"]))
    if state == "nodes_missing":
        return text("mgwf.readiness.nodes_missing", nodes=", ".join(readiness["missing_nodes"]))
    if state == "invalid":
        return text("mgwf.readiness.invalid", reason=text(readiness["reason"]))
    return text(f"mgwf.readiness.{state}")


def body_text(part: dict) -> dict:
    if part["part"] == "waiting_version":
        return {"id": "mgwf.row.waiting_version", "texts": [text("mgwf.row.waiting_version", new=part["version"])]}
    if part["part"] == "missing_nodes":
        return {"id": "mgwf.row.missing_nodes", "texts": part["nodes"]}
    return {"id": "mgwf.row.missing_models",
            "texts": [text("mgwf.manual.file", name=file["name"], folder=file["folder_kind"]) for file in part["files"]]}


def item_text(item: dict) -> dict:
    badges = {"default": text("mgwf.row.default_badge"), "active": text("mgwf.row.active_badge")}
    readiness = item["readiness"]
    return {"id": "mgwf.workflow.item", "name": item["name"],
            "version": text("mgwf.row.version", version=item["version"]),
            "badges": [badges[badge] for badge in item["badges"]],
            "readiness": {"id": "mgwf.workflow.readiness", "state": readiness} if readiness else None}


def relations(width: int, may_write: bool) -> list[dict]:
    found = [
        {"rule": "gap_equals", "upper": SECTION_ABOVE, "lower": "mgwf.section.header", "reference": SIBLING_CARD_GAP},
        *({"rule": "gap_equals", "upper": f"mgwf.row.{upper}", "lower": f"mgwf.row.{lower}",
           "reference": SIBLING_CARD_GAP} for upper, lower in zip(MODES, MODES[1:])),
        *({"rule": "inside", "subject": "mgwf.row.readiness", "container": f"mgwf.row.{mode}/mgwf.row.header"}
          for mode in MODES),
        *({"rule": "above", "subject": f"mgwf.row.{mode}/mgwf.row.header", "reference": f"mgwf.row.{mode}/mgwf.workflow.list"}
          for mode in MODES),
    ]
    if may_write:
        found += [{"rule": "follows", "subject": "mgwf.row.recheck", "reference": "mgwf.row.readiness",
                   "container": f"mgwf.row.{mode}/mgwf.row.header"} for mode in MODES]
    if width in HEADING_STYLE_WIDTHS:
        found.append({"rule": "same_text_style", "subject": "mgwf.section.heading", "reference": SIBLING_HEADING})
        if may_write:
            found += [
                {"rule": "same_button_style", "subject": "mgwf.import.action", "reference": SIBLING_SECONDARY_BUTTON},
                {"rule": "at_end_of", "subject": "mgwf.import.action", "container": "mgwf.section.header"},
                {"rule": "centred_on", "subject": "mgwf.import.action", "reference": "mgwf.section.heading"},
            ]
    if width == NARROW_WIDTH:
        found += [{"rule": "fully_visible", "subjects": narrow_subjects(may_write)},
                  {"rule": "no_horizontal_scroll"}]
    return found


def narrow_subjects(may_write: bool) -> list[str]:
    per_card = ["mgwf.row.title", "mgwf.row.readiness"] + (["mgwf.row.recheck"] if may_write else [])
    header = ["mgwf.section.heading"] + (["mgwf.import.action"] if may_write else [])
    return header + [f"mgwf.row.{mode}/{part}" for mode in MODES for part in per_card]


def as_json(tree) -> bytes:
    return (json.dumps(tree, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


if __name__ == "__main__":
    sys.exit(main())
