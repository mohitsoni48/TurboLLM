"""The disk rule of model downloads (DLSF-C-006): the free space must hold the bytes still to write of every unfinished
row on the volume plus the new bytes, times `value:mgwf.download.disk_margin`.

Input: {"free": n | null (null: the free space cannot be read), "unfinished_remaining": [n, ...] (queued, downloading,
        paused, and failed rows that kept their partial file, on the same volume), "new_bytes": n}
Output: {"allowed": true}
     or {"refused": {"code": "insufficient_disk", "need": bytes, "free": bytes, "string": key,
                     "params": {"need": GB text, "free": GB text}}}
     or {"refused": {"code": "insufficient_disk", "string": "dlsf.error.free_space_unreadable", "warning": "names the folder"}}
`need` is the bytes to write times the margin, rounded up; GB texts are bytes / 10^9 with one decimal.
"""
import math

from dlsf_spec_tables import disk_margin, require_string


def evaluate(case: dict) -> dict:
    to_write = sum(case["unfinished_remaining"]) + case["new_bytes"]
    free = case["free"]
    if free is None:
        return {"refused": {"code": "insufficient_disk", "string": require_string("dlsf.error.free_space_unreadable"),
                            "warning": "names the folder"}}
    need = math.ceil(to_write * disk_margin())
    if free >= need:
        return {"allowed": True}
    return {"refused": {"code": "insufficient_disk", "need": need, "free": free,
                        "string": require_string("dlsf.error.insufficient_disk"),
                        "params": {"need": gigabytes(need), "free": gigabytes(max(0, free))}}}


def gigabytes(byte_count: int) -> str:
    return f"{byte_count / 1e9:.1f}"
