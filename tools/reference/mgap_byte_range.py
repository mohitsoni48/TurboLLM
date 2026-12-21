"""Single byte-range answers of video content (MGAP-C-042, MGAP-C-112), by HTTP range semantics.

Input: {"size": stored item size in bytes, "range": the Range header, or null}.
Output: {"status": 200 | 206 | 416, "first", "last", "length"} (byte positions inclusive; none for 416).
A last position beyond the item is lowered to its last byte; a first position at or beyond the end is
unsatisfiable.
"""
import re

SINGLE_RANGE = re.compile(r"^bytes=(\d+)-(\d*)$")


def evaluate(request: dict) -> dict:
    size = request["size"]
    if request["range"] is None:
        return {"status": 200, "first": 0, "last": size - 1, "length": size}
    parsed = SINGLE_RANGE.match(request["range"])
    if not parsed or (parsed.group(2) and int(parsed.group(2)) < int(parsed.group(1))):
        raise ValueError(f"not a single first-last range: {request['range']!r}")
    first = int(parsed.group(1))
    last = min(int(parsed.group(2)), size - 1) if parsed.group(2) else size - 1
    if first >= size:
        return {"status": 416}
    return {"status": 206, "first": first, "last": last, "length": last - first + 1}
