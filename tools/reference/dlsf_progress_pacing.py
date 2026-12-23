"""Pacing of a media model set's progress events (DLSF-C-012, DLSF-C-104).

Input: {"changes": [{"at": ms, "part_way": bool}]} row changes of one mode in time order, each changing what the event
       would carry; `part_way` says whether a file of the set is part-way after that change.
Output: {"sent": [{"at": ms, "carries": index of the latest change it carries}]}: while a file is part-way at most one
        event per `value:dlsf.media.progress_interval_ms`, the change held back sent when the interval is up; a change
        while no file is part-way is sent at once. Nothing is sent twice for the same change.
"""
from dlsf_spec_tables import number


def evaluate(case: dict) -> dict:
    interval = number("dlsf.media.progress_interval_ms")
    changes = case["changes"]
    sent, last_sent_at, flush_at = [], None, None

    def try_send(now: int, latest: int) -> None:
        nonlocal last_sent_at, flush_at
        if sent and sent[-1]["carries"] == latest:
            return
        wait = 0 if last_sent_at is None else last_sent_at + interval - now
        if wait > 0 and changes[latest]["part_way"]:
            flush_at = flush_at if flush_at is not None else now + wait
            return
        sent.append({"at": now, "carries": latest})
        last_sent_at = now

    for index, change in enumerate(changes):
        while flush_at is not None and flush_at <= change["at"]:
            due, flush_at = flush_at, None
            try_send(due, index - 1)
        try_send(change["at"], index)
    while flush_at is not None:
        due, flush_at = flush_at, None
        try_send(due, len(changes) - 1)
    return {"sent": sent}
