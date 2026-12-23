"""Judge of the media host's record of deletes from one forwarding device (ERRS-C-006, ERRS-C-103), used on the
flush flows.

Input: {"made": media IDs in the order they were deleted on the device,
        "requests": [{"id": str, "start_ms": int, "end_ms": int, "answer": "ok" | "unreachable" | "error"}] as the
                    host stub recorded them,
        "queued_after": media IDs still queued on the device at the end, in queue order,
        "is_complete": whether the host was reachable long enough for every delete to have been sent}
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  missing        is_complete and a delete made has no request answered ok
  repeated       a delete has more than one request answered ok
  out_of_order   the first ok answers are not in the order the deletes were made
  overlap        two requests to the host were open at the same time (a second flush ran alongside)
  queue_wrong    queued_after is not the deletes made without an ok answer, in the order made
"""


def evaluate(case: dict) -> dict:
    made, requests = case["made"], sorted(case["requests"], key=lambda r: r["start_ms"])
    sent = [r["id"] for r in requests if r["answer"] == "ok"]
    violations = set()
    if case["is_complete"] and set(made) - set(sent):
        violations.add("missing")
    if len(sent) != len(set(sent)):
        violations.add("repeated")
    first_sent = list(dict.fromkeys(sent))
    if first_sent != sorted(first_sent, key=lambda media_id: made.index(media_id) if media_id in made else len(made)):
        violations.add("out_of_order")
    if any(later["start_ms"] < earlier["end_ms"] for earlier, later in zip(requests, requests[1:])):
        violations.add("overlap")
    if case["queued_after"] != [media_id for media_id in made if media_id not in sent]:
        violations.add("queue_wrong")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}
