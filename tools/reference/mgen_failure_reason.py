"""Failure reasons of MGEN-C-014: one category, one reason key from the Strings table, detail cut to the cap.

Input: {"category": failure category, "detail": backend text or {"repeat": text, "times": n} or null}.
Output: {"reason_key": string key, "detail_chars": kept length or null}.
"""
from mgen_spec_tables import number, string_exists

CATEGORIES = (
    "not_configured", "backend_start_failed", "backend_unreachable", "backend_failed", "forward_not_configured",
    "forward_unreachable", "forward_forbidden", "queue_full", "invalid_input", "output_unsupported",
    "output_too_large", "permission_denied",
)
SPECIAL_REASON_KEYS = {
    "invalid_input": "mgen.error.field_invalid",
    "forward_not_configured": "mgen.setup.forward_not_configured",
}


def evaluate(failure: dict) -> dict:
    category = failure["category"]
    if category not in CATEGORIES:
        raise ValueError(f"unknown failure category {category!r}")
    reason_key = SPECIAL_REASON_KEYS.get(category, f"mgen.error.{category}")
    if not string_exists(reason_key):
        raise ValueError(f"string:{reason_key} is not in the Strings table")
    return {"reason_key": reason_key, "detail_chars": kept_detail_length(category, failure.get("detail"))}


def kept_detail_length(category: str, detail) -> int | None:
    if category != "backend_failed" or detail is None:
        return None
    text = detail["repeat"] * detail["times"] if isinstance(detail, dict) else detail
    return min(len(text), number("mgen.failure.detail_max_chars"))
