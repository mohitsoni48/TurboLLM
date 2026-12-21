"""What an accepted download confirmation starts (MGWF-C-021, MGWF-C-022, MGWF-C-107).

Input: {"free_bytes": free space on the destination disk, "present": ["<folder kind>/<name>" ComfyUI lists],
        "live": [{"dest": "<folder kind>/<name>", "remaining": bytes}] unfinished downloads (queued or downloading,
        chat models included) on that disk, "confirmations": [{"key", "files": [{"name", "folder_kind", "bytes"}]}]
        accepted in this order}.
Output: {"results": one per confirmation: {"started": [names]}, {"started": [], "refused": "insufficient_disk"} or
         {"started": [], "repeat": true}}.

Files ComfyUI lists or a live download already targets are skipped; a repeated key adds nothing. The set may start
only when free space is at least (its bytes plus every live download's remaining bytes) times
value:mgwf.download.disk_margin; a started file becomes live.
"""
from mgwf_spec_tables import margin


def evaluate(case: dict) -> dict:
    live = {download["dest"]: download["remaining"] for download in case["live"]}
    accepted_keys, results = set(), []
    for confirmation in case["confirmations"]:
        if confirmation["key"] in accepted_keys:
            results.append({"started": [], "repeat": True})
            continue
        wanted = files_to_fetch(confirmation["files"], set(case["present"]), live)
        need = (sum(wanted.values()) + sum(live.values())) * margin("mgwf.download.disk_margin")
        if case["free_bytes"] < need:
            results.append({"started": [], "refused": "insufficient_disk"})
            continue
        accepted_keys.add(confirmation["key"])
        live.update(wanted)
        results.append({"started": [dest.split("/", 1)[1] for dest in wanted]})
    return {"results": results}


def files_to_fetch(files: list[dict], present: set[str], live: dict) -> dict[str, int]:
    wanted = {}
    for file in files:
        dest = f"{file['folder_kind']}/{file['name']}"
        if dest not in present and dest not in live:
            wanted[dest] = file["bytes"]
    return wanted
