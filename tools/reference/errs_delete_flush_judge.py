"""Judge of the media host's record of deletes from one forwarding device (ERRS-C-006, ERRS-C-016, ERRS-C-103), used
on the flush flows.

Input: {"made": media IDs in the order they were deleted on the device,
        "requests": [{"id": str, "start_ms": int, "end_ms": int, "answer": HTTP status | "unreachable" | "error"}] as
                    the host stub recorded them ("error" is a flush that failed on the device before an answer),
        "queued_after": media IDs still queued on the device at the end, in queue order,
        "is_complete": whether the host was reachable and accepting deletes long enough for every delete to be sent}
A success (2xx) or not-found (404) answer marks a delete sent; any other status is a refusal and leaves it queued.
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  missing        is_complete and a delete made has no answer that marks it sent
  repeated       a delete is requested again after an answer that marked it sent
  out_of_order   the first requests of the deletes are not in the order the deletes were made
  overlap        two requests to the host were open at the same time (a second flush ran alongside)
  queue_wrong    queued_after is not the deletes made without an answer that marks them sent, in the order made
"""
NOT_FOUND = 404


def evaluate(case: dict) -> dict:
    made, requests = case["made"], sorted(case["requests"], key=lambda r: r["start_ms"])
    sent = {r["id"] for r in requests if marks_sent(r["answer"])}
    violations = set()
    if case["is_complete"] and set(made) - sent:
        violations.add("missing")
    if is_requested_after_sent(requests):
        violations.add("repeated")
    if is_first_request_out_of_order(requests, made):
        violations.add("out_of_order")
    if any(later["start_ms"] < earlier["end_ms"] for earlier, later in zip(requests, requests[1:])):
        violations.add("overlap")
    if case["queued_after"] != [media_id for media_id in made if media_id not in sent]:
        violations.add("queue_wrong")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def is_first_request_out_of_order(requests: list[dict], made: list[str]) -> bool:
    first_requested = list(dict.fromkeys(r["id"] for r in requests))
    return first_requested != sorted(first_requested, key=lambda media_id: made.index(media_id) if media_id in made
                                     else len(made))


def marks_sent(answer: int | str) -> bool:
    return isinstance(answer, int) and (200 <= answer < 300 or answer == NOT_FOUND)


def is_requested_after_sent(requests: list[dict]) -> bool:
    done = set()
    for request in requests:
        if request["id"] in done:
            return True
        if marks_sent(request["answer"]):
            done.add(request["id"])
    return False
