"""The structured tool result the model receives for a generate call (MGCH-C-003, MGCH-C-005, MGCH-C-008, MGCH-C-040,
MGCH-C-101).

Input: {"job": the parent's job record when a job was created} or {"refusal": {"category", "reason", "fields"}} when
the parent refused the submission.
Output: the tool result record, built from the job record only; a done result carries `value:mgch.tool.shown_note`.
"""
from mgch_spec_tables import chat_value_text


def evaluate(outcome: dict) -> dict:
    if "refusal" in outcome:
        return refused_result(outcome["refusal"])
    return job_result(outcome["job"])


def refused_result(refusal: dict) -> dict:
    result = {"status": "refused", "category": refusal["category"], "reason": refusal["reason"]}
    if refusal.get("fields"):
        result["fields"] = refusal["fields"]
    return result


def job_result(job: dict) -> dict:
    state = job["state"]
    result = {"status": state, "job_id": job["id"]}
    if state == "done":
        result.update(done_details(job))
    elif state == "failed":
        result.update(category=job["category"], reason=job["reason"])
    elif state == "cancelled":
        result["cancelled_by"] = "user"
    elif state != "interrupted":
        raise ValueError(f"job {job['id']} has not ended: {state}")
    return result


def done_details(job: dict) -> dict:
    resolved = job["resolved"]
    return {
        "media_items": [media_item(item) for item in job["media"]],
        "seed": resolved["seed"],
        "steps": resolved["steps"],
        "size": {"width": resolved["width"], "height": resolved["height"]},
        "length_s": resolved.get("length_s"),
        "workflow": job["workflow"],
        "shown_to_user": True,
        "note": chat_value_text("mgch.tool.shown_note"),
    }


def media_item(item: dict) -> dict:
    described = {"id": item["id"], "type": item["type"], "width": item["width"], "height": item["height"]}
    if item["type"] == "video":
        described["duration_s"] = item["duration_s"]
    return described
