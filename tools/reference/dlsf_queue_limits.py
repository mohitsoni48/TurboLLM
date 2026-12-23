"""Queue limits of model downloads (DLSF-C-009): finished-row trimming and the folder size cap.

Input: {"check": "trim", "rows": [[status, count], ...]} rows in creation order, run-length encoded, as they stand after
        a new row was created
    or {"check": "folder", "files": n}
Output: trim: {"dropped": [positions, 0-based in creation order]} (done and cancelled rows beyond
        `value:dlsf.downloads.max_finished_rows`, oldest first; other rows are never dropped)
        folder: {"allowed": true} or {"refused": {"code": "invalid_request"}} past `value:dlsf.downloads.max_folder_files`.
"""
from dlsf_spec_tables import number

FINISHED = ("done", "cancelled")


def evaluate(case: dict) -> dict:
    if case["check"] == "folder":
        if case["files"] > number("dlsf.downloads.max_folder_files"):
            return {"refused": {"code": "invalid_request"}}
        return {"allowed": True}
    statuses = [status for status, count in case["rows"] for _ in range(count)]
    excess = sum(status in FINISHED for status in statuses) - number("dlsf.downloads.max_finished_rows")
    finished_positions = [position for position, status in enumerate(statuses) if status in FINISHED]
    return {"dropped": finished_positions[:max(0, excess)]}
