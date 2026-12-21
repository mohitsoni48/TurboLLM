"""Removing the model files TurboLLM downloaded for one mode (MGWF-C-031, MGWF-C-111).

Input: {"mode", "comfy_local": the ComfyUI install is on this machine, "set_downloading": a download of the mode's set
        is running, "record": [{"path", "bytes", "mtime", "used_by": [modes whose default uses it]}] files TurboLLM
        downloaded, "disk": {path: {"bytes", "mtime"}} files now in ComfyUI's folders, "job_paths": files a queued
        or running job's graph names, "accept": the user accepts the confirmation, "vanish_before_delete": listed
        files that disappear between confirmation and deletion}.
Output: {"offered": false} or {"offered": true, "listed": [{"path", "bytes", "shared_with": [modes]}], "total",
         "result": "declined" | "busy" | "removed", "deleted": [paths], "freed": bytes actually deleted}.
A recorded file is listed only while its size and modification time match the record.
"""


def evaluate(case: dict) -> dict:
    mine = [entry for entry in case["record"] if case["mode"] in entry["used_by"]]
    if not (case["comfy_local"] and not case["set_downloading"] and mine):
        return {"offered": False}
    listed = [entry for entry in mine if still_as_downloaded(entry, case["disk"])]
    shown = [{"path": entry["path"], "bytes": entry["bytes"],
              "shared_with": sorted(set(entry["used_by"]) - {case["mode"]})} for entry in listed]
    outcome = {"offered": True, "listed": shown, "total": sum(entry["bytes"] for entry in listed)}
    if not case["accept"]:
        return {**outcome, "result": "declined", "deleted": [], "freed": 0}
    if any(entry["path"] in case["job_paths"] for entry in listed):
        return {**outcome, "result": "busy", "deleted": [], "freed": 0}
    deleted = [entry for entry in listed if entry["path"] not in case["vanish_before_delete"]]
    return {**outcome, "result": "removed", "deleted": [entry["path"] for entry in deleted],
            "freed": sum(entry["bytes"] for entry in deleted)}


def still_as_downloaded(entry: dict, disk: dict) -> bool:
    found = disk.get(entry["path"])
    return found is not None and found["bytes"] == entry["bytes"] and found["mtime"] == entry["mtime"]
