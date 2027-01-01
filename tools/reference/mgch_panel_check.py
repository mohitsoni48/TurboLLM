"""What the generation panel shows and whether Generate sends (MGCH-C-013, MGCH-C-014, MGCH-C-015, MGCH-C-107).

Input: {"mode": "image" | "video", "advanced_expanded": bool, "fields": the entered values (prompt, seed, steps,
length_s; absent or null means empty), "workflow": {"maps": fields the selected workflow uses, "length_s": [min, max]
the workflow allows for video}}.
Output: {"visible": fields shown, "unused": shown fields disabled with `string:mgch.panel.field_unused`,
"errors": {field: string key}, "generate_enabled": bool, "sends": bool}. Ranges are the parent's values narrowed by
the workflow (media-generation/workflows).
"""
from mgch_spec_tables import chat_string, parent_range, parent_string

BASIC_FIELDS = ["prompt", "size", "input_image"]
ADVANCED_FIELDS = ["seed", "steps", "negative_prompt", "workflow"]
WORKFLOW_MAPPED_FIELDS = {"seed", "steps", "negative_prompt"}


def evaluate(panel: dict) -> dict:
    visible = visible_fields(panel)
    unused = [field for field in visible
              if field in WORKFLOW_MAPPED_FIELDS and field not in panel["workflow"]["maps"]]
    errors = {field: parent_string("mgen.error.field_invalid") for field in out_of_range_fields(panel)}
    is_enabled = bool((panel["fields"].get("prompt") or "").strip())
    return {"visible": visible, "unused": unused, "unused_text": chat_string("mgch.panel.field_unused"),
            "errors": errors, "generate_enabled": is_enabled, "sends": is_enabled and not errors}


def visible_fields(panel: dict) -> list[str]:
    fields = BASIC_FIELDS + (["length_s"] if panel["mode"] == "video" else [])
    return fields + (ADVANCED_FIELDS if panel["advanced_expanded"] else [])


def out_of_range_fields(panel: dict) -> list[str]:
    ranges = {"steps": parent_range("mgen.steps.range"), "seed": parent_range("mgen.seed.range")}
    if panel["mode"] == "video":
        ranges["length_s"] = narrowed(parent_range("mgen.video.length_s"), panel["workflow"]["length_s"])
    entered = panel["fields"]
    return [field for field, (low, high) in ranges.items()
            if entered.get(field) is not None and not low <= entered[field] <= high]


def narrowed(outer: tuple[int, int], workflow: list[int]) -> tuple[int, int]:
    return max(outer[0], workflow[0]), min(outer[1], workflow[1])
