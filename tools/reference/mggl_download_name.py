"""The download file name of `value:mggl.download.name` (MGGL-C-020, MGGL-C-104), built from the record only:
`turbollm-{mode}-{yyyyMMdd-HHmmss}-{id8}.{ext}`, the created time in the local time of the device that saves,
the first eight characters of the media ID and the extension of the content type. Prompt text and any
backend-supplied file name never reach it.

Input: {"mode": the record's mode ID, "created_utc": ISO time, "utc_offset_minutes": local offset,
        "media_id", "content_type", "prompt", "backend_name"}.
Output: {"name": file name} or {"error": "unknown_content_type"} for a type outside the parent's image and video types.
"""
from datetime import datetime, timedelta

EXTENSION = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm"}


def evaluate(record: dict) -> dict:
    extension = EXTENSION.get(record["content_type"])
    if extension is None:
        return {"error": "unknown_content_type"}
    return {"name": f"turbollm-{record['mode']}-{local_stamp(record)}-{record['media_id'][:8]}.{extension}"}


def local_stamp(record: dict) -> str:
    created = datetime.fromisoformat(record["created_utc"].replace("Z", "+00:00"))
    return (created + timedelta(minutes=record["utc_offset_minutes"])).strftime("%Y%m%d-%H%M%S")
