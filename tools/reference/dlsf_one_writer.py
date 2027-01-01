"""One writer per file (DLSF-C-008): what an enqueue or a resume does when another live row holds the same file.

Input: {"rows": [{"id", "dest", "url", "status"}], "folds_case": bool (the file system ignores letter case),
        "request": {"op": "enqueue", "dest", "url", "raw_address": bool} | {"op": "resume", "id"}}
Output: {"created": true} | {"held": row id} | {"queued": row id}
      | {"refused": {"code": "download_in_progress", "string": key, "params"?: {"filename"}}}
Live rows are queued, downloading or paused. A resume is refused while another row is queued or downloading the file.
"""
import posixpath

from dlsf_spec_tables import require_string

LIVE = ("queued", "downloading", "paused")
WRITING = ("queued", "downloading")


def evaluate(case: dict) -> dict:
    request = case["request"]
    if request["op"] == "resume":
        return resume(case, request["id"])
    return enqueue(case, request)


def enqueue(case: dict, request: dict) -> dict:
    holder = holder_of(case, request["dest"], LIVE, exclude=None)
    if holder is None:
        return {"created": True}
    if request["raw_address"] and holder["url"] != request["url"]:
        return {"refused": {"code": "download_in_progress", "string": require_string("dlsf.error.in_progress_other_url"),
                            "params": {"filename": posixpath.basename(request["dest"])}}}
    return {"held": holder["id"]}


def resume(case: dict, row_id: str) -> dict:
    row = next(r for r in case["rows"] if r["id"] == row_id)
    if holder_of(case, row["dest"], WRITING, exclude=row_id) is not None:
        return {"refused": {"code": "download_in_progress", "string": require_string("dlsf.error.in_progress")}}
    return {"queued": row_id}


def holder_of(case: dict, dest: str, statuses: tuple, exclude: str | None) -> dict | None:
    def same(other: str) -> bool:
        return other.lower() == dest.lower() if case["folds_case"] else other == dest
    return next((r for r in case["rows"] if r["id"] != exclude and r["status"] in statuses and same(r["dest"])), None)
