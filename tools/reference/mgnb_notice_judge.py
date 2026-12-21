"""Judge of one subscriber's captured event log for `media.verdict` notices (MGNB-C-102), used on logs the flows capture.

Input: {"events": [{"type": "media.added" | "media.verdict" | "media.deleted", "body": the notice's fields}]} in
receive order; every body names the item as "id".
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  before_added    a media.verdict arrived before the item's media.added
  after_deleted   a media.verdict arrived after the item's media.deleted
  repeated        a second media.verdict for the same item
  not_final       a media.verdict carries a verdict other than safe, flagged or unchecked
  extra_fields    a media.verdict carries a field other than id, verdict and reason (content, scores, paths)
"""
VERDICT_FIELDS = {"id", "verdict", "reason"}
FINAL_VERDICTS = {"safe", "flagged", "unchecked"}


def evaluate(log: dict) -> dict:
    violations, added, deleted, judged = set(), set(), set(), set()
    for event in log["events"]:
        body = event["body"]
        item_id = body["id"]
        if event["type"] == "media.added":
            added.add(item_id)
        elif event["type"] == "media.deleted":
            deleted.add(item_id)
        else:
            violations |= verdict_violations(body, item_id in added, item_id in deleted, item_id in judged)
            judged.add(item_id)
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def verdict_violations(body: dict, is_added: bool, is_deleted: bool, is_judged: bool) -> set[str]:
    found = set()
    if not is_added:
        found.add("before_added")
    if is_deleted:
        found.add("after_deleted")
    if is_judged:
        found.add("repeated")
    if body.get("verdict") not in FINAL_VERDICTS:
        found.add("not_final")
    if set(body) - VERDICT_FIELDS:
        found.add("extra_fields")
    return found
