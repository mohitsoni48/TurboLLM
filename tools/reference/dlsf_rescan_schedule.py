"""When finished model downloads rescan the model library (DLSF-C-010, DLSF-C-105).

Input: {"rows": [{"id", "kind": "chat" | "media", "settles_at": ms, "outcome": "done" | "error" | "cancelled"}]}
       every row is queued or downloading from 0 until it settles; rows settling at one time settle in listed order.
Output: {"rescans": [{"at": ms, "for_row": id}]}: a finished chat model row rescans at once when no other row is queued
        or downloading; otherwise one rescan is held back until `value:dlsf.downloads.rescan_interval_ms` after the
        first held request, or until the last row settles, whichever is first. `for_row` is the last row whose finish
        requested it, the row a failed rescan's warning names. Media model rows request none.
"""
from dlsf_spec_tables import number


def evaluate(case: dict) -> dict:
    interval = number("dlsf.downloads.rescan_interval_ms")
    unsettled = {row["id"] for row in case["rows"]}
    held_until, held_for, rescans = None, None, []
    for row in sorted(case["rows"], key=lambda r: r["settles_at"]):
        if held_until is not None and held_until <= row["settles_at"]:
            rescans.append({"at": held_until, "for_row": held_for})
            held_until = None
        unsettled.discard(row["id"])
        if row["outcome"] == "done" and row["kind"] == "chat":
            held_for = row["id"]
            if unsettled and held_until is None:
                held_until = row["settles_at"] + interval
            elif not unsettled:
                rescans.append({"at": row["settles_at"], "for_row": held_for})
                held_until = None
                continue
        if held_until is not None and not unsettled:
            rescans.append({"at": row["settles_at"], "for_row": held_for})
            held_until = None
    if held_until is not None:
        rescans.append({"at": held_until, "for_row": held_for})
    return {"rescans": rescans}
