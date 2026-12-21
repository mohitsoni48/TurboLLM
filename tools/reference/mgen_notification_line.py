"""The Android foreground service notification line of MGEN-A-002 for this phone's forwarded jobs.

Input: {"jobs": [{"mode", "state", "stage": stage string key, "percent": number}] in acceptance order}.
Output: {"line": "existing"} when no job is unfinished, otherwise {"title": string key, "stage": string key,
         "percent": whole number or null, "more_queued": count or null}.
The earliest accepted unfinished job is described; its percent shows once it has left queued (MGEN-C-085).
"""
from mgen_percent_display import shown_percent

END_STATES = {"done", "failed", "cancelled", "interrupted"}
VIDEO_MODES = {"text_to_video", "image_to_video"}


def evaluate(phone: dict) -> dict:
    unfinished = [job for job in phone["jobs"] if job["state"] not in END_STATES]
    if not unfinished:
        return {"line": "existing"}
    earliest = unfinished[0]
    return {
        "title": "mgen.notify.title_video" if earliest["mode"] in VIDEO_MODES else "mgen.notify.title_image",
        "stage": earliest["stage"],
        "percent": None if earliest["state"] == "queued" else shown_percent(earliest["percent"]),
        "more_queued": len(unfinished) - 1 or None,
    }
