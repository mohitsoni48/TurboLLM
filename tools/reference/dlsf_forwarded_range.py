"""A forwarding device's answer to a download or view address of an item on the media host (DLSF-C-050, DLSF-C-108),
the same as the media host's own transfer address (MGGL-C-104).

Input: {"size": bytes, "media_id": text, "range": header | null, "if_range": header | null,
        "host_honours_range": bool (false: a media host of an older version that answers a ranged read whole)}
Output: {"status": 200 | 206 | 416, "bytes": [first, last] inclusive | null, "content_range": text | null,
         "accept_ranges": "bytes", "etag": "\"<media id>\""}
One `bytes=` span is served (a suffix span is the file's last bytes); several spans or another unit serve the whole
file; `If-Range` naming anything but the item's ETag serves the whole file.
"""
import re

SPAN = re.compile(r"^bytes=(\d*)-(\d*)$")


def evaluate(case: dict) -> dict:
    size, etag = case["size"], f"\"{case['media_id']}\""
    whole = answer(200, [0, size - 1], None, etag)
    if not case["host_honours_range"]:
        return whole
    if case["if_range"] is not None and case["if_range"].strip() != etag:
        return whole
    span = byte_span(case["range"], size)
    if span is None:
        return whole
    if span == "unsatisfiable":
        return answer(416, None, f"bytes */{size}", etag)
    first, last = span
    return answer(206, [first, last], f"bytes {first}-{last}/{size}", etag)


def byte_span(header: str | None, size: int):
    named = SPAN.match(header.strip()) if header else None
    if not named or (named.group(1) == "" and named.group(2) == ""):
        return None
    if named.group(1) == "":
        suffix = int(named.group(2))
        return "unsatisfiable" if suffix == 0 or size == 0 else (max(0, size - suffix), size - 1)
    first = int(named.group(1))
    last = size - 1 if named.group(2) == "" else min(int(named.group(2)), size - 1)
    return "unsatisfiable" if first >= size or last < first else (first, last)


def answer(status: int, served: list | None, content_range: str | None, etag: str) -> dict:
    return {"status": status, "bytes": served, "content_range": content_range, "accept_ranges": "bytes", "etag": etag}
