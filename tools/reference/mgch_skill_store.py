"""The skill store's reserved-ID refusal on create and import (MGCH-C-018, MGCH-C-107).

A created skill's ID is the one given; an imported skill's ID is derived from its name the way the existing skill
store derives it (lowercase, every run of other characters becomes `-`, outer dashes trimmed, at most 64 characters).
Only the reserved-ID rule is modelled; the store's other refusals (invalid or built-in ID, the skill cap) are not.
Input: {"operation": "create" | "import", "id": given ID (create) or "name": the skill's name (import)}.
Output: {"id": the resolved ID, "stored": bool, "refusal": {"key", "id"} or null}.
"""
import re

from mgch_spec_tables import chat_string

RESERVED_IDS = ("image", "video")


def evaluate(request: dict) -> dict:
    skill_id = request["id"] if request["operation"] == "create" else derived_id(request["name"])
    if skill_id in RESERVED_IDS:
        return {"id": skill_id, "stored": False, "refusal": {"key": chat_string("mgch.skill.reserved_id"), "id": skill_id}}
    return {"id": skill_id, "stored": True, "refusal": None}


def derived_id(name: str) -> str:
    return re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-")[:64]
