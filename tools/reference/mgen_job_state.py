"""Job state rules of MGEN-C-013, MGEN-C-044 and MGEN-C-102: one owner applies events in order, end states absorb.

Input: {"events": [...]} with events "start", "free_gpu", "render", "save", "done", "fail", "cancel",
"backend_progress" and "backend_output" (a late backend report).
Output: {"state", "history": states entered in order, "backend_interrupts", "has_media", "cancel_answers"}.
A queued job is cancelled by removing it from the backend queue, a running one by one backend interrupt.
"""
END_STATES = {"done", "failed", "cancelled", "interrupted"}
RUNNING_STATES = {"rendering", "saving"}
STATE_AFTER = {"start": "starting", "free_gpu": "freeing_gpu", "render": "rendering", "save": "saving",
               "done": "done", "fail": "failed"}


def evaluate(job: dict) -> dict:
    record = {"state": "queued", "history": ["queued"], "backend_interrupts": 0, "has_media": False,
              "cancel_answers": []}
    for event in job["events"]:
        apply(record, event)
    return record


def apply(record: dict, event: str) -> None:
    if event == "cancel":
        cancel(record)
    elif record["state"] in END_STATES or event in ("backend_progress", "backend_output"):
        return
    else:
        enter(record, STATE_AFTER[event])
        record["has_media"] = event == "done"


def cancel(record: dict) -> None:
    if record["state"] not in END_STATES:
        if record["state"] in RUNNING_STATES:
            record["backend_interrupts"] += 1
        enter(record, "cancelled")
    record["cancel_answers"].append(record["state"])


def enter(record: dict, state: str) -> None:
    record["state"] = state
    record["history"].append(state)
