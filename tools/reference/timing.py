"""Reference for the time and reply limits (CU-C-012.2, .3, .4)."""

TIME_LIMIT_MS = 60 * 60 * 1000
REPLY_LIMIT_MS = 10 * 60 * 1000


def evaluate(run):
    worked = 0
    for segment in run["segments"]:
        if segment["kind"] == "waiting":
            continue
        length = segment["ms"]
        until_time_limit = TIME_LIMIT_MS - worked
        over_reply_limit = segment["kind"] == "model" and length > REPLY_LIMIT_MS
        if over_reply_limit and REPLY_LIMIT_MS < until_time_limit:
            return {"ended": "reply-limit"}
        if length >= until_time_limit:
            return {"ended": "time-limit"}
        worked += length
    return {"ended": None}
