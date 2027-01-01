"""The answer of each serve route for one stored item (media-store-integrity MSTI-C-004, MSTI-C-104): status, the
headers the answer must carry with their values, and the bytes sent. Headers not listed are not judged.

Input:
  "route":        "parent_file" (the parent's media file read) | "gallery_view" | "gallery_download" (the gallery's
                  transfer address in its two forms) | "api_content" (the API's video content)
  "size":         the stored item's size in bytes
  "media_id":     the item's media ID
  "content_type": the stored content type
  "item":         "live" | "deleted" (deleted after the address was issued, for the gallery routes)
  "range":        the Range header, or null
  "if_range":     the If-Range header, or null (gallery routes only)
Output: {"status", "headers": {name: value}} plus "first" and "last" (inclusive byte positions sent) for 200 and 206,
"disposition" ("inline" | "attachment") for the gallery routes, and "code" for a JSON refusal. A 416 answer keeps
today's form (MSTI-C-004.14, MSTI-SF-8): "body_length" 0 and "absent_headers", the headers a body answer carries that
it must not.
"""
import re

SINGLE_RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")
GALLERY_ROUTES = {"gallery_view", "gallery_download"}
RANGED_ROUTES = GALLERY_ROUTES | {"api_content"}
BODY_ONLY_HEADERS = ["accept-ranges", "cache-control", "content-disposition", "content-type", "etag",
                     "x-content-type-options"]


def evaluate(request: dict) -> dict:
    route = request["route"]
    if request["item"] == "deleted":
        return deleted_answer(route)
    size = request["size"]
    span = asked_span(request) if route in RANGED_ROUTES else None
    if span == "unsatisfiable":
        return unsatisfiable_answer(size)
    first, last = span or (0, size - 1)
    is_partial = span is not None
    answer = {"status": 206 if is_partial else 200, "headers": body_headers(request, first, last, is_partial),
              "first": first, "last": last}
    if route in GALLERY_ROUTES:
        answer["disposition"] = "attachment" if route == "gallery_download" else "inline"
    return answer


def unsatisfiable_answer(size: int) -> dict:
    return {"status": 416, "headers": {"content-range": f"bytes */{size}"}, "body_length": 0,
            "absent_headers": BODY_ONLY_HEADERS}


def deleted_answer(route: str) -> dict:
    if route in GALLERY_ROUTES:
        return {"status": 404, "headers": {}}
    return {"status": 404, "headers": {}, "code": "not_found"}


def asked_span(request: dict):
    """The inclusive span a single Range asks for, None for the whole file, or "unsatisfiable"."""
    if request["route"] in GALLERY_ROUTES and request["if_range"] is not None and request["if_range"] != validator(request):
        return None
    parsed = SINGLE_RANGE.match((request["range"] or "").strip())
    if not parsed or parsed.group(1) == parsed.group(2) == "":
        return None
    size = request["size"]
    if parsed.group(1) == "":
        suffix = int(parsed.group(2))
        return "unsatisfiable" if suffix == 0 or size == 0 else (max(0, size - suffix), size - 1)
    first = int(parsed.group(1))
    last = min(int(parsed.group(2)), size - 1) if parsed.group(2) else size - 1
    return "unsatisfiable" if first >= size or last < first else (first, last)


def body_headers(request: dict, first: int, last: int, is_partial: bool) -> dict:
    size = request["size"]
    headers = {
        "content-type": request["content_type"],
        "x-content-type-options": "nosniff",
        "content-length": str(last - first + 1),
    }
    if request["route"] in RANGED_ROUTES:
        headers["accept-ranges"] = "bytes"
    if is_partial:
        headers["content-range"] = f"bytes {first}-{last}/{size}"
    if request["route"] in GALLERY_ROUTES:
        headers["etag"] = validator(request)
        headers["cache-control"] = "no-store"
    return headers


def validator(request: dict) -> str:
    return f'"{request["media_id"]}"'
