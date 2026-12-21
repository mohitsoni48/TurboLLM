"""Video status of successive retrievals of one video (MGAP-C-041, MGAP-C-105, the Video status table).

Input: {"reads": [{"state": parent job state, "percent": parent percent or null, "failure": {"category", "reason"}
only for state failed}]}, in retrieval order.
Output: {"reads": [{"status", "progress", "error": null or {"code", "message"}, "has_completed_at"}]}.
`progress` is the parent percent rounded down, 100 when done, and never lower than the last value sent for the ID.
"""
import math

from mgap_spec_tables import string_key

STATUS_OF = {"queued": "queued", "starting": "in_progress", "freeing_gpu": "in_progress",
             "rendering": "in_progress", "saving": "in_progress", "done": "completed",
             "failed": "failed", "interrupted": "failed", "cancelled": "failed"}


def evaluate(video: dict) -> dict:
    sent, highest = [], 0
    for read in video["reads"]:
        highest = max(highest, progress_of(read))
        sent.append({"status": STATUS_OF[read["state"]], "progress": highest, "error": error_of(read),
                     "has_completed_at": read["state"] == "done"})
    return {"reads": sent}


def progress_of(read: dict) -> int:
    if read["state"] == "done":
        return 100
    return math.floor(read["percent"]) if read.get("percent") is not None else 0


def error_of(read: dict) -> dict | None:
    state = read["state"]
    if state == "failed":
        return {"code": read["failure"]["category"], "message": read["failure"]["reason"]}
    if state == "interrupted":
        return {"code": "interrupted", "message": string_key("mgen.state.interrupted")}
    if state == "cancelled":
        return {"code": "cancelled", "message": string_key("mgap.error.cancelled")}
    return None
