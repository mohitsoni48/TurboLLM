"""The availability owner (CHEF-C-081, CHEF-C-082, CHEF-C-108): every observation of availability, whoever made it, is
reported to one owner, which publishes `mgen.availability` only when the state differs from the last one it holds;
reads then answer the owner's state. Each observation carries the time its probe started; the owner ignores one that
started before the last observation it recorded, so a late, older answer cannot undo a newer one.

Input: {"last": the state the owner holds before, "observations": [{"by": observer, "state": state, "started": time}]}
in the order the owner receives them. Observers: watch, status_read, availability_read, submit, backend_start,
forwarding_link. "started" is given on every observation of a case or on none; with none, each probe started when it
was received.
Output: {"published": [states, in order], "publisher": "availability_owner" when anything is published, else null,
"read_answers": the state a read answers afterwards, "ignored": [observers whose answers were ignored, in order]}.
"""
OBSERVERS = {"watch", "status_read", "availability_read", "submit", "backend_start", "forwarding_link"}


def evaluate(case: dict) -> dict:
    observations = case["observations"]
    held, published, ignored = case["last"], [], []
    last_recorded_start = None
    for started, observation in zip(start_times(observations), observations):
        if observation["by"] not in OBSERVERS:
            raise ValueError(f"unknown observer {observation['by']!r}")
        if last_recorded_start is not None and started < last_recorded_start:
            ignored.append(observation["by"])
            continue
        last_recorded_start = started
        if observation["state"] != held:
            held = observation["state"]
            published.append(held)
    return {"published": published, "publisher": "availability_owner" if published else None,
            "read_answers": held, "ignored": ignored}


def start_times(observations: list) -> list:
    given = [observation.get("started") for observation in observations]
    if all(started is None for started in given):
        return list(range(len(observations)))
    if any(started is None for started in given):
        raise ValueError("give 'started' on every observation of a case or on none")
    return given
