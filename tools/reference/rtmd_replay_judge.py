"""Judge of one corpus case replayed against a daemon (RTMD-C-101, RTMD-C-011.8), applied to every replay.

Input: {"recorded": answer, "replayed": answer, "changedBy": requirement IDs the corpus lists for this case,
        "environment": {"recorded": {...}, "replayed": {...}} (optional, see rtmd_normalise)}
An answer is rtmd_normalise's input answer, holding only the headers the case records.
Output: {"verdict": "pass" | "fail", "reason": text, "differences": sorted parts that differ after normalising}:
  parts are "status", "body", "frames" and "header:<name>" (a header recorded on one side only differs too).
Reasons:
  equal                     no change listed and none seen
  listed_change             the answer differs and the corpus lists RTMD-C-011 for it
  unlisted_change           the answer differs and the corpus lists no requirement for it
  change_by_other           the corpus lists a requirement other than RTMD-C-011 for a case
  listed_change_not_seen    the corpus lists RTMD-C-011 for a case whose answer does not differ
"""
from rtmd_normalise import normalise

FIX_REQUIREMENT = "RTMD-C-011"
PASSING_REASONS = {"equal", "listed_change"}


def evaluate(case: dict) -> dict:
    environment = case.get("environment", {})
    recorded = normalise(case["recorded"], environment.get("recorded", {}))
    replayed = normalise(case["replayed"], environment.get("replayed", {}))
    differences = differing_parts(recorded, replayed)
    reason = judged_reason(case["changedBy"], bool(differences))
    return {"verdict": "pass" if reason in PASSING_REASONS else "fail", "reason": reason, "differences": differences}


def differing_parts(recorded: dict, replayed: dict) -> list[str]:
    parts = [part for part in ("status", "body", "frames") if recorded.get(part) != replayed.get(part)]
    header_names = set(recorded["headers"]) | set(replayed["headers"])
    parts += [f"header:{name}" for name in header_names if recorded["headers"].get(name) != replayed["headers"].get(name)]
    return sorted(parts)


def judged_reason(changed_by: list[str], is_different: bool) -> str:
    if any(requirement != FIX_REQUIREMENT for requirement in changed_by):
        return "change_by_other"
    if changed_by:
        return "listed_change" if is_different else "listed_change_not_seen"
    return "unlisted_change" if is_different else "equal"
