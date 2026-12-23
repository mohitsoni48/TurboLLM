"""Expected result of one attachment cleanup run (ERRS-C-005, ERRS-C-107), used to judge the janitor driver.

Input: {"rows": [{"id": str, "attachments": the stored attachments text, "local": bool}],
        "files": [{"name": str, "age_s": int}], "grace_s": int}
The backfill reads local rows whose text holds an inline image (`"data:image/`); the collection reads rows whose text
names an attachment file (`"attachment:`). A value is readable when it parses as a list whose every entry is text.
Output: {"deleted": sorted file names, "warned": sorted message IDs, one warn line each in the run, even for a row both
         steps met, "unchanged": sorted IDs the backfill must leave byte-for-byte as they are, "sweeps_ran": true}
A run that met an unreadable row deletes no attachment file; otherwise files older than the grace period that no
readable row names are deleted.
"""
import json

INLINE_IMAGE = '"data:image/'
REFERENCE = '"attachment:'
REF_PREFIX = "attachment:"


def evaluate(case: dict) -> dict:
    backfilled = [row for row in case["rows"] if row["local"] and INLINE_IMAGE in row["attachments"]]
    collected = [row for row in case["rows"] if REFERENCE in row["attachments"]]
    unreadable = {row["id"] for row in backfilled + collected if attachment_list(row["attachments"]) is None}
    return {
        "deleted": [] if unreadable else unreferenced_old_files(case, collected),
        "warned": sorted(unreadable),
        "unchanged": sorted(row["id"] for row in backfilled if row["id"] in unreadable),
        "sweeps_ran": True,
    }


def attachment_list(text: str) -> list[str] | None:
    try:
        parsed = json.loads(text)
    except ValueError:
        return None
    is_readable = isinstance(parsed, list) and all(isinstance(entry, str) for entry in parsed)
    return parsed if is_readable else None


def unreferenced_old_files(case: dict, collected: list[dict]) -> list[str]:
    named = {entry[len(REF_PREFIX):] for row in collected for entry in attachment_list(row["attachments"])
             if entry.startswith(REF_PREFIX)}
    return sorted(f["name"] for f in case["files"] if f["name"] not in named and f["age_s"] > case["grace_s"])
