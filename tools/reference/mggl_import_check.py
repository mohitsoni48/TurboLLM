"""Bounds and checks on an untrusted with-media export at import (MGGL-C-042, MGGL-C-106).

Whole-file refusals, in the order they are found: the file is over `value:mggl.import.max_bytes` (checked while it
streams in); its content signature is neither an archive nor JSON, or an archive holds no chat file ("invalid");
the archive's directory lists more than `value:mggl.import.max_entries` entries, or declares an unpacked total over
`value:mggl.import.max_bytes`; the entries' actual unpacked sizes, counted while reading (a lying directory
does not help), exceed that total. A too-large refusal (file size, entry count or unpacked total) is shown with
`string:mggl.import.too_large`, an invalid one with `string:mggl.import.invalid`. A refused file creates nothing.
Per-entry outcomes for media entries a message refers to: imported, or left out (and counted in
`string:mggl.import.skipped`) when named outside the export, missing, not an image or video by content, or larger
than the parent's `value:mgen.media.max_bytes`, or whose content hash, computed while it streams, differs from its
description's (MGGL-C-106). Entries no message refers to are ignored and never unpacked.

Input: {"file_bytes", "signature": "archive" | "json" | "other", "has_chat_file": bool,
        "entries": [{"name", "declared_bytes", "actual_bytes", "head_hex", "referenced": bool,
                     "hash_matches": whether the entry's SHA-256 equals its description's}],
        "missing_references": number of descriptions naming an entry the archive lacks}.
Output: {"outcome": "refused", "refusal": "too_large" | "invalid" | "too_many_entries" | "unpacked_too_large",
         "message": string key} or
        {"outcome": "imported", "imported": [names], "skipped": [{"name", "reason"}], "skipped_count", "ignored": [names]}.
"""
from mgen_content_type import sniff
from mggl_spec_tables import media_max_bytes, number

REFUSAL_MESSAGE = {"too_large": "mggl.import.too_large", "too_many_entries": "mggl.import.too_large",
                   "unpacked_too_large": "mggl.import.too_large", "invalid": "mggl.import.invalid"}


def evaluate(upload: dict) -> dict:
    refusal = whole_file_refusal(upload)
    if refusal:
        return {"outcome": "refused", "refusal": refusal, "message": REFUSAL_MESSAGE[refusal]}
    referenced = [entry for entry in upload["entries"] if entry["referenced"]]
    skipped = [{"name": entry["name"], "reason": reason} for entry in referenced if (reason := left_out(entry))]
    skipped += [{"name": None, "reason": "missing"}] * upload.get("missing_references", 0)
    skipped_names = {item["name"] for item in skipped}
    return {"outcome": "imported",
            "imported": [entry["name"] for entry in referenced if entry["name"] not in skipped_names],
            "skipped": skipped, "skipped_count": len(skipped),
            "ignored": [entry["name"] for entry in upload["entries"] if not entry["referenced"]]}


def whole_file_refusal(upload: dict):
    cap = number("mggl.import.max_bytes")
    if upload["file_bytes"] > cap:
        return "too_large"
    if upload["signature"] == "other" or (upload["signature"] == "archive" and not upload["has_chat_file"]):
        return "invalid"
    if len(upload["entries"]) > number("mggl.import.max_entries"):
        return "too_many_entries"
    if sum(entry["declared_bytes"] for entry in upload["entries"]) > cap:
        return "unpacked_too_large"
    if sum(unpacked_bytes(entry) for entry in upload["entries"]) > cap:
        return "unpacked_too_large"
    return None


def unpacked_bytes(entry: dict) -> int:
    """Bytes actually read from an entry: unreferenced, outside and declared-too-large entries are never unpacked,
    and reading an entry stops one byte past the per-file limit."""
    if not entry["referenced"] or is_outside(entry["name"]) or entry["declared_bytes"] > media_max_bytes():
        return 0
    return min(entry["actual_bytes"], media_max_bytes() + 1)


def left_out(entry: dict):
    if is_outside(entry["name"]):
        return "outside"
    if max(entry["declared_bytes"], entry["actual_bytes"]) > media_max_bytes():
        return "too_large"
    if not sniff(bytes.fromhex(entry["head_hex"])).startswith(("image/", "video/")):
        return "not_media"
    if not entry["hash_matches"]:
        return "hash_mismatch"
    return None


def is_outside(name: str) -> bool:
    parts = name.replace("\\", "/").split("/")
    return name.startswith(("/", "\\")) or (len(name) > 1 and name[1] == ":") or ".." in parts
