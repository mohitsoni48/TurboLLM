"""TSUP-C-031 and TSUP-C-032: one remote ingress patch per daemon, and revoking one caller's key only.

Input: {"events": ["open A" | "close A" | "revoke A" | "teardown", ...]} for one daemon, in order.
The first caller opened patches the daemon's remote ingress; later callers only mint keys on it. Closing a caller
neither restores the ingress nor removes its key (its behaviour before this feature, apart from the ingress restore
that TSUP-C-031 moves to teardown). Revoking removes that caller's key only. Teardown restores the ingress once.
Output: {"patches": n, "restores": n, "ingress": "patched" | "original", "keys": live keys sorted,
         "authenticates": {caller still open: whether its request authenticates}}.
"""


def evaluate(request: dict) -> dict:
    patches = restores = 0
    is_patched = False
    keys, open_callers = set(), []
    for event in request["events"]:
        action, _, caller = event.partition(" ")
        if action == "open":
            if not is_patched:
                patches, is_patched = patches + 1, True
            keys.add(caller)
            open_callers.append(caller)
        elif action == "close":
            open_callers.remove(caller)
        elif action == "revoke":
            keys.discard(caller)
        elif action == "teardown":
            if is_patched:
                restores, is_patched = restores + 1, False
            open_callers.clear()
        else:
            raise ValueError(f"unknown event {event!r}")
    return {"patches": patches, "restores": restores, "ingress": "patched" if is_patched else "original",
            "keys": sorted(keys), "authenticates": {c: is_patched and c in keys for c in open_callers}}
