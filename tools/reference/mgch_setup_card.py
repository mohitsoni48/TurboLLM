"""When a setup card replaces a result or the panel's Generate, and what it says (MGCH-C-040, MGCH-C-041, MGCH-C-105,
MGCH-A-001).

Input: {"category": a refusal or failure category} for a requested generation, or {"availability": the parent's
availability state} for the open panel.
Output for a category: {"setup_card": bool} and, when shown, {"message": string key, "action": string key or null,
"retry": true}. Output for availability: {"setup_card": bool, "generate_enabled": bool} and, when shown, the message
and action.
"""
from mgch_spec_tables import parent_string

SETUP_TEXT = {
    "not_configured": ("mgen.setup.not_configured", "mgen.setup.open_settings"),
    "forward_not_configured": ("mgen.setup.forward_not_configured", "mgen.setup.open_link_settings"),
    "backend_unreachable": ("mgen.error.backend_unreachable", None),
    "backend_start_failed": ("mgen.error.backend_start_failed", None),
    "forward_unreachable": ("mgen.error.forward_unreachable", None),
    "forward_forbidden": ("mgen.error.forward_forbidden", None),
}
AVAILABILITY_CATEGORY = {
    "not_configured": "not_configured",
    "forward_not_configured": "forward_not_configured",
    "unreachable": "backend_unreachable",
    "forward_unreachable": "forward_unreachable",
    "forward_forbidden": "forward_forbidden",
}
GENERATE_ENABLED_AVAILABILITY = {"stopped_startable", "starting", "ready"}


def evaluate(trigger: dict) -> dict:
    if "category" in trigger:
        return category_card(trigger["category"])
    return panel_card(trigger["availability"])


def category_card(category: str) -> dict:
    if category not in SETUP_TEXT:
        return {"setup_card": False}
    return {"setup_card": True, **setup_text(category), "retry": True}


def panel_card(availability: str) -> dict:
    if availability in GENERATE_ENABLED_AVAILABILITY:
        return {"setup_card": False, "generate_enabled": True}
    return {"setup_card": True, "generate_enabled": False, **setup_text(AVAILABILITY_CATEGORY[availability])}


def setup_text(category: str) -> dict:
    message, action = SETUP_TEXT[category]
    return {"message": parent_string(message), "action": parent_string(action) if action else None}
