"""Expected link-state reports a forwarding device's followers hear (ERRS-C-011, ERRS-C-105), used to judge the
follower log.

Input: {"attempts": ["fail" | "open" | "drop", ...]}: each attempt to open the host's event stream fails or opens,
and an open stream may drop.
Output: {"reports": ["down" | "opened", ...], "start_warns": int}
`down` after a failed attempt or a drop and `opened` on every open, each only when the state changes;
`start_warns` counts the warn lines of failed attempts before the stream first opened: one for the first, none after.
"""


def evaluate(case: dict) -> dict:
    reports, state, has_opened, start_warns = [], None, False, 0
    for attempt in case["attempts"]:
        new_state = "opened" if attempt == "open" else "down"
        if attempt == "fail" and not has_opened and start_warns == 0:
            start_warns = 1
        has_opened = has_opened or attempt == "open"
        if new_state != state:
            reports.append(new_state)
            state = new_state
    return {"reports": reports, "start_warns": start_warns}
