"""Expected output of one media relay whose page stops reading (ERRS-C-007.4 to ERRS-C-007.7), used to judge the
relay driver's capture.

Input: {"offered": [{"name": str, "count": int} | {"name": "mgen.preview", "frame": str}]} offered in order after the
first snapshot was written and while the page reads nothing; the page then reads again.
Output: {"sent": runs of what the page then receives, {"name", "count"} for events and snapshots and
         {"name": "mgen.preview", "frame"} for a preview frame, "closed": bool, "warns": int}.
Job and status events (and a waiting snapshot or preview) beyond `value:errs.relay.max_pending_events` are replaced by
one snapshot queued after every unsent media notice, and the waiting preview frame is dropped; a media notice beyond
`value:errs.relay.max_pending_notices` closes the relay with one warn line naming the bound, and nothing more is sent.
"""
from errs_spec_tables import number

NOTICES = {"media.added", "media.deleted", "media.verdict"}
SNAPSHOT = "mgen.snapshot"
PREVIEW = "mgen.preview"


def evaluate(case: dict) -> dict:
    max_events, max_notices = number("errs.relay.max_pending_events"), number("errs.relay.max_pending_notices")
    pending, latest_frame, notices = [], None, 0
    for offer in case["offered"]:
        if offer["name"] == PREVIEW:
            if latest_frame is None:
                pending.append(PREVIEW)
            latest_frame = offer["frame"]
            continue
        for _ in range(offer["count"]):
            if len(pending) - notices >= max_events:
                pending = [name for name in pending if name in NOTICES] + [SNAPSHOT]
                latest_frame = None
            if offer["name"] in NOTICES:
                notices += 1
                if notices > max_notices:
                    return {"sent": [], "closed": True, "warns": 1}
            pending.append(offer["name"])
    return {"sent": runs(pending, latest_frame), "closed": False, "warns": 0}


def runs(pending: list[str], latest_frame: str | None) -> list[dict]:
    out = []
    for name in pending:
        if name == PREVIEW:
            out.append({"name": PREVIEW, "frame": latest_frame})
        elif out and out[-1]["name"] == name:
            out[-1]["count"] += 1
        else:
            out.append({"name": name, "count": 1})
    return out
