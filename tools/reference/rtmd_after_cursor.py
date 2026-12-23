"""The External Chat API run stream's `after` cursor as it is today (RTMD-C-010), for RTMD-C-010.2 and RTMD-C-010.3.

Input: {"after": the query text, or null when absent, "lastSeq": the run's last frame's event_seq (0 for none yet),
        "oldestRetained": the event_seq of the oldest frame still in the replay buffer (lastSeq + 1 when none is)}
Output: {"status": 200, "firstFrameId": the first numbered frame's id, or null when the stream only follows}
     or {"status": 400, "code": "invalid_input", "param": "after"}  not an integer, or past the last frame
     or {"status": 409, "code": "replay_window_exceeded"}          the cursor's next frame has left the buffer
`after` is exclusive: the stream starts at after + 1; absent, empty or at most 0 starts at the first frame (1).
The query text is read as a decimal number; JS-only number forms (hexadecimal, exponents) are not covered.
"""
FIRST_EVENT_SEQ = 1
INVALID_AFTER = {"status": 400, "code": "invalid_input", "param": "after"}
AGED_OUT = {"status": 409, "code": "replay_window_exceeded"}


def evaluate(request: dict) -> dict:
    after = cursor_number(request["after"])
    if after is None:
        return INVALID_AFTER
    start = max(after + 1, FIRST_EVENT_SEQ)
    next_seq = request["lastSeq"] + 1
    if start > next_seq:
        return INVALID_AFTER
    if start == next_seq:
        return {"status": 200, "firstFrameId": None}
    if start < request["oldestRetained"]:
        return AGED_OUT
    return {"status": 200, "firstFrameId": start}


def cursor_number(text: str | None) -> int | None:
    """The cursor as an integer (0 when absent or empty), or None when it is not an integer."""
    if not text:
        return 0
    try:
        number = float(text)
    except ValueError:
        return None
    return int(number) if number.is_integer() else None
