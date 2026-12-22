"""What an accepted download confirmation starts (MGWF-C-021, MGWF-C-022, MGWF-C-107).

Input: {"free_bytes": free space on the destination disk, "present": ["<folder kind>/<name>" ComfyUI lists],
        "unfinished": [{"dest": "<folder kind>/<name>", "remaining": bytes, "state": "queued" | "downloading" |
        "paused" | "failed_partial"}] unfinished downloads on that disk, chat models included, "confirmations":
        [{"key", "files": [{"name", "folder_kind", "bytes"}]}] accepted in this order}.
Output: {"results": one per confirmation: {"started": [names]}, {"started": [], "refused": "insufficient_disk"} or
         {"started": [], "repeat": true}}.

Files ComfyUI lists or a queued or downloading download already targets are skipped; a repeated key adds nothing. The
set may start only when free space is at least (its bytes plus the remaining bytes of every unfinished download, paused
and failed ones with their partial file included) times value:mgwf.download.disk_margin; a started file is queued.
"""
from mgwf_spec_tables import margin

ACTIVE = ("queued", "downloading")


def evaluate(case: dict) -> dict:
    unfinished = [dict(download) for download in case["unfinished"]]
    accepted_keys, results = set(), []
    for confirmation in case["confirmations"]:
        if confirmation["key"] in accepted_keys:
            results.append({"started": [], "repeat": True})
            continue
        wanted = files_to_fetch(confirmation["files"], set(case["present"]), unfinished)
        if not fits_on_disk(case["free_bytes"], sum(wanted.values()) + remaining_bytes(unfinished)):
            results.append({"started": [], "refused": "insufficient_disk"})
            continue
        accepted_keys.add(confirmation["key"])
        unfinished += [{"dest": dest, "remaining": size, "state": "queued"} for dest, size in wanted.items()]
        results.append({"started": [dest.split("/", 1)[1] for dest in wanted]})
    return {"results": results}


def fits_on_disk(free_bytes: int, bytes_to_write: int) -> bool:
    return free_bytes >= bytes_to_write * margin("mgwf.download.disk_margin")


def remaining_bytes(unfinished: list[dict]) -> int:
    return sum(download["remaining"] for download in unfinished)


def files_to_fetch(files: list[dict], present: set[str], unfinished: list[dict]) -> dict[str, int]:
    targeted = {download["dest"] for download in unfinished if download["state"] in ACTIVE}
    wanted = {}
    for file in files:
        dest = f"{file['folder_kind']}/{file['name']}"
        if dest not in present and dest not in targeted:
            wanted[dest] = file["bytes"]
    return wanted
