"""What a model download's request carries and what it does with the reply (DLSF-C-001, DLSF-C-003, DLSF-C-004, DLSF-C-101).

Input: {"row": {"kind": "chat" | "media", "origin": "repo" | "url" | "hf_commit", "part_bytes": n, "total": n (0 unknown),
                "has_sha256": bool, "validator": text | null, "file_version": {"etag"?, "last_modified"?} | null,
                "part_passes_checks": bool (the partial file's size and checksum, read only on a 416)},
        "reply": {"status": n, "content_range": text | null, "etag": text | null, "last_modified": text | null},
        "after_416": bool (the reply answers the request made without a range after a 416; default false)}
Output: {"request": {"range": "bytes=<n>-" | null, "if_range": text | null}, "outcome": one of
          "append" (a 206 continues the partial file),
          "write_from_zero" (the whole file is written from byte 0; "part": "discarded" when one existed),
          "finish_from_part" (a 416 whose partial file passes: the row ends done, no further request),
          "retry_without_range" (a 416 whose partial file fails: it is removed, "total" is the 416's length or null),
          "restart_same_attempt" (a media model row's source changed: the partial file is removed, one more request),
          "error" (with the spec's "string", its "params", "code" and "failure" where the spec names them, and "part")}
Status codes other than 200, 206 and 416 stand for any refusal the spec names only as `string:dlsf.error.http`.
"""
import re
from email.utils import parsedate_to_datetime

from dlsf_spec_tables import require_string

CONTENT_RANGE = re.compile(r"^bytes[\s=]+(\d+)-(\d+)/(\d+|\*)$", re.IGNORECASE)
UNSATISFIED = re.compile(r"^bytes[\s=]+\*/(\d+)$", re.IGNORECASE)


def evaluate(case: dict) -> dict:
    row, reply = case["row"], case["reply"]
    after_416 = case.get("after_416", False)
    resuming = row["part_bytes"] > 0 and not after_416
    request = {"range": f"bytes={row['part_bytes']}-" if resuming else None,
               "if_range": row["validator"] if resuming and row["validator"] else None}
    return {"request": request, **judge(row, reply, resuming)}


def judge(row: dict, reply: dict, resuming: bool) -> dict:
    status = reply["status"]
    if status == 416 and resuming:
        return settle_416(row, reply)
    if status not in (200, 206):
        return {"outcome": "error", "string": require_string("dlsf.error.http"), "params": {"status": status},
                "part": "none"}
    if row["has_sha256"] and row["file_version"] and row["origin"] != "hf_commit" and version_changed(row["file_version"], reply):
        return source_changed(row)
    if status == 206 and resuming and not continues(row, reply):
        if row["kind"] == "media":
            return {"outcome": "restart_same_attempt", "part": "removed"}
        return {"outcome": "error", "string": require_string("dlsf.error.not_continuing"), "part": "removed"}
    if status == 206 and resuming:
        return {"outcome": "append", "from_byte": row["part_bytes"]}
    return {"outcome": "write_from_zero", **({"part": "discarded"} if row["part_bytes"] > 0 else {})}


def settle_416(row: dict, reply: dict) -> dict:
    if row["part_passes_checks"]:
        return {"outcome": "finish_from_part", "requests": 1}
    named = UNSATISFIED.match((reply["content_range"] or "").strip())
    return {"outcome": "retry_without_range", "part": "removed", "total": int(named.group(1)) if named else None}


def source_changed(row: dict) -> dict:
    if row["kind"] == "media":
        return {"outcome": "restart_same_attempt", "part": "removed"}
    key = "dlsf.error.file_changed_url" if row["origin"] == "url" else "dlsf.error.file_changed_repo"
    return {"outcome": "error", "code": "file_changed", "failure": "source_changed", "string": require_string(key),
            "part": "removed"}


def continues(row: dict, reply: dict) -> bool:
    """A 206 continues the partial file: same validator and file version, a range from its length to the last byte."""
    if row["validator"] and validator_changed(row["validator"], reply):
        return False
    if row["file_version"] and version_changed(row["file_version"], reply):
        return False
    return range_continues(reply["content_range"], row["part_bytes"], row["total"])


def validator_changed(stored: str, reply: dict) -> bool:
    if is_http_date(stored):
        theirs = reply["last_modified"]
    else:
        theirs = None if (reply["etag"] or "").startswith("W/") else reply["etag"]
    return bool(theirs) and theirs != stored


def version_changed(stored: dict, reply: dict) -> bool:
    """Another ETag (compared weakly) or another Last-Modified; two matching strong ETags name the same file."""
    etag = reply["etag"]
    if stored.get("etag") and etag:
        if opaque(stored["etag"]) != opaque(etag):
            return True
        if not stored["etag"].startswith("W/") and not etag.startswith("W/"):
            return False
    last_modified = reply["last_modified"]
    return bool(stored.get("last_modified")) and bool(last_modified) and not same_date(stored["last_modified"], last_modified)


def range_continues(content_range: str | None, start: int, total: int) -> bool:
    named = CONTENT_RANGE.match(content_range.strip()) if content_range else None
    if not named:
        return True
    if int(named.group(1)) != start:
        return False
    full = total if named.group(3) == "*" else int(named.group(3))
    if total > 0 and full != total:
        return False
    return full <= 0 or int(named.group(2)) == full - 1


def opaque(etag: str) -> str:
    return etag[2:] if etag.startswith("W/") else etag


def is_http_date(text: str) -> bool:
    return bool(re.match(r"^[A-Za-z]{3,9},? .*\d{2}:\d{2}:\d{2}", text))


def same_date(first: str, second: str) -> bool:
    try:
        return parsedate_to_datetime(first) == parsedate_to_datetime(second)
    except (TypeError, ValueError):
        return first == second
