"""Whether one file of an accepted set may start, resume or be tried again (MGWF-C-022, MGWF-C-107).

Input: {"free_bytes": free space on the destination disk now, "unfinished": [{"dest", "remaining", "state": "queued" |
        "downloading" | "paused" | "failed_partial"}] every unfinished download on that disk, the file itself
        included, "file": the dest about to start, resume or be tried again}.
Output: {"proceeds": true} or {"proceeds": false, "message": "mgwf.download.insufficient_disk"}.

The guard counts the remaining bytes of every unfinished download on the disk, not only the file's own, times
value:mgwf.download.disk_margin. What becomes of a file that does not proceed is not specified and not judged.
"""
from mgwf_download_plan import fits_on_disk, remaining_bytes


def evaluate(case: dict) -> dict:
    if case["file"] not in {download["dest"] for download in case["unfinished"]}:
        raise ValueError(f"{case['file']} must be one of the unfinished downloads it is judged against")
    if fits_on_disk(case["free_bytes"], remaining_bytes(case["unfinished"])):
        return {"proceeds": True}
    return {"proceeds": False, "message": "mgwf.download.insufficient_disk"}
