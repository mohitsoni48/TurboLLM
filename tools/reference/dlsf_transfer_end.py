"""How a model download's transfer ends once its body has ended (DLSF-C-005, DLSF-C-020, DLSF-C-101).

Input: {"kind": "chat" | "media", "declared_total": n (0 when no length was ever known), "received": n,
        "sha256_matches": true | false | null (null: the row has no SHA-256), "is_gguf": bool,
        "gguf_cut_short": bool (the GGUF header names a longer file), "write_error": null | "disk_full",
        "name_taken": bool (a file holds the destination name when the final name is taken)}
Output: {"status": "done" | "error", "part": "kept" | "none", and for an error the spec's "string" with "failure",
         "code", "received" and the outcome of the final name where the spec names them; for done the final file,
         the provenance entry and whether a rescan is requested}.
"""
from dlsf_spec_tables import require_string


def evaluate(case: dict) -> dict:
    for rule in (disk_full, media_short, size_differs, checksum_differs, gguf_short, name_taken):
        ended = rule(case)
        if ended:
            return ended
    return {"status": "done", "part": "none", "final_file": "source_bytes", "provenance": True,
            "rescan": case["kind"] == "chat"}


def disk_full(case: dict) -> dict | None:
    if case["write_error"] != "disk_full":
        return None
    return error("dlsf.error.storage_full", failure="insufficient_disk", part="kept")


def media_short(case: dict) -> dict | None:
    if case["kind"] != "media" or case["declared_total"] <= 0 or case["received"] >= case["declared_total"]:
        return None
    return error("dlsf.error.media_incomplete", failure="network", part="kept")


def size_differs(case: dict) -> dict | None:
    if case["declared_total"] <= 0 or case["received"] == case["declared_total"]:
        return None
    return error("dlsf.error.size_mismatch", failure="network", part="none", received=0)


def checksum_differs(case: dict) -> dict | None:
    if case["sha256_matches"] is not False:
        return None
    return error("dlsf.error.checksum_failed", failure="checksum", part="none", final_name="absent")


def gguf_short(case: dict) -> dict | None:
    if case["declared_total"] > 0 or not case["is_gguf"] or not case["gguf_cut_short"]:
        return None
    return error("dlsf.error.gguf_incomplete", part="kept")


def name_taken(case: dict) -> dict | None:
    if not case["name_taken"]:
        return None
    return error("dlsf.error.dest_exists", code="dest_exists", failure="other", part="none",
                 existing_file="unchanged", provenance=False, rescan=False)


def error(key: str, **fields) -> dict:
    return {"status": "error", "string": require_string(key), **fields}
