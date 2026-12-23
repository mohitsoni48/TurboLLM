"""The availability owner (CHEF-C-081, CHEF-C-108): every observation of availability, whoever made it, is reported to
one owner, which publishes `mgen.availability` only when the state differs from the last one it holds; reads then
answer the owner's state.

Input: {"last": the state the owner holds before, "observations": [{"by": observer, "state": state}]} in the order the
owner receives them. Observers: watch, status_read, availability_read, submit, backend_start, forwarding_link.
Output: {"published": [states, in order], "publisher": "availability_owner" when anything is published, else null,
"read_answers": the state a read answers afterwards}.
"""
OBSERVERS = {"watch", "status_read", "availability_read", "submit", "backend_start", "forwarding_link"}


def evaluate(case: dict) -> dict:
    held, published = case["last"], []
    for observation in case["observations"]:
        if observation["by"] not in OBSERVERS:
            raise ValueError(f"unknown observer {observation['by']!r}")
        if observation["state"] != held:
            held = observation["state"]
            published.append(held)
    return {"published": published, "publisher": "availability_owner" if published else None, "read_answers": held}
