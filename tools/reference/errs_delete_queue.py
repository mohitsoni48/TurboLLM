"""Expected deletes a media host receives from one forwarding device, and what stays queued, for a sequence of deletes
and link events (ERRS-C-006.8, ERRS-C-016, ERRS-C-103), used to judge the refused-delete and ordering flows.

Input: {"steps": [{"delete": media ID} | {"cut": true} | {"link_up": true}] in the order the test does them,
        "answers": {media ID: [HTTP statuses the host stub answers that ID's requests with, in order]}}
The host starts reachable. A delete is queued in the order made, whatever its ID and the clock, and starts a flush; a
link-up starts a flush. A flush with the host reachable sends every queued delete once, in queue order: a success
(2xx) or not-found (404) answer marks it sent; any other status is a refusal that keeps it queued, writes one warn line
naming the media ID and the status, and lets the flush go on. With the host cut, a flush reaches the host with nothing.
An ID with no scripted answer left is answered 200.
Output: {"requests": [[media ID, status]] as the host stub records them, in order,
         "queued_after": media IDs still queued, in queue order,
         "warns": [{"media_id": str, "status": int}] in order}
Only sequences that refuse each delete at most once are modelled: the spec fixes one line for one refusal.
"""
NOT_FOUND = 404
DEFAULT_ANSWER = 200


def evaluate(case: dict) -> dict:
    answers = {media_id: list(statuses) for media_id, statuses in case["answers"].items()}
    queue, requests, warns = [], [], []
    is_reachable = True
    for step in case["steps"]:
        if "cut" in step:
            is_reachable = False
            continue
        if "link_up" in step:
            is_reachable = True
        else:
            queue.append(step["delete"])
        if is_reachable:
            queue = flush(queue, answers, requests, warns)
    return {"requests": requests, "queued_after": queue, "warns": warns}


def flush(queue: list[str], answers: dict, requests: list, warns: list) -> list[str]:
    kept = []
    for media_id in queue:
        scripted = answers.get(media_id) or []
        status = scripted.pop(0) if scripted else DEFAULT_ANSWER
        requests.append([media_id, status])
        if marks_sent(status):
            continue
        if any(warn["media_id"] == media_id for warn in warns):
            raise ValueError(f"{media_id} is refused twice; only one refusal per delete is modelled")
        warns.append({"media_id": media_id, "status": status})
        kept.append(media_id)
    return kept


def marks_sent(status: int) -> bool:
    return 200 <= status < 300 or status == NOT_FOUND
