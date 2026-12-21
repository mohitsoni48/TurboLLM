"""What a card's polite live region announces during one job (MGCH-C-071, MGCH-C-109).

Input: {"events": the job's events in order, each {"state": job state, "step"?: number}}.
Output: {"announcements": [{"state": state, "politeness": "polite"}]}: one per change of stage and one for the end,
never one per step, and nothing after the end.
"""
ENDED = {"done", "failed", "cancelled", "interrupted"}


def evaluate(job: dict) -> dict:
    announcements, previous = [], None
    for event in job["events"]:
        state = event["state"]
        if previous in ENDED:
            break
        if state != previous:
            announcements.append({"state": state, "politeness": "polite"})
        previous = state
    return {"announcements": announcements}
