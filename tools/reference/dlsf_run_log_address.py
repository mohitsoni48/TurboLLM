"""What a run log address answers over its life (DLSF-C-030, DLSF-C-106).

Input: {"issued_at": ms, "bound_to": "owner" | "api_key", "events": [{"at": ms, "op": "get" | "revoke_key" | "restart"}]}
Output: {"answers": ["file" | "not_found", ...]} one per get: the address serves once (spent when its request starts),
        for `value:dlsf.address.lifetime_s` after it was issued (a get at exactly the lifetime still serves), only while
        the key that asked for it is valid, and never after a daemon restart.
"""
from dlsf_spec_tables import number


def evaluate(case: dict) -> dict:
    expires_at = case["issued_at"] + number("dlsf.address.lifetime_s") * 1000
    is_void, answers = False, []
    for event in case["events"]:
        if event["op"] == "restart" or (event["op"] == "revoke_key" and case["bound_to"] == "api_key"):
            is_void = True
        elif event["op"] == "get":
            serves = not is_void and event["at"] <= expires_at
            answers.append("file" if serves else "not_found")
            is_void = True if serves else is_void
    return {"answers": answers}
