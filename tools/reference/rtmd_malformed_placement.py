"""Where the malformed-body answer sits among the checks around a route's body read (RTMD-C-011, RTMD-C-011.9 to
RTMD-C-011.13): which check answers a request with a malformed body that also fails other checks.

Input: {"route": "send" | "continue" | "code_session_first", "failing": names of the checks the request fails}
Output: {"answeredBy": the earliest failing check in the route's order, or null when none fails}
Orders (each name stands for that check's recorded answer in the corpus, `malformed` for RTMD-C-011's):
  send                conversation_gate (403), body_cap (413), malformed, unknown_conversation (404)
  continue            conversation_gate (403), malformed, unknown_conversation (404)
  code_session_first  code_key_check (403), unknown_session (404), malformed; a Code route that looks its
                      session up before reading its body, such as the session title route
Send and continue read their body before they look the conversation up, so an unknown conversation gets the
malformed answer; the gate is middleware and the send's cap is part of its body read, so both stay before it.
"""
CHECK_ORDER = {
    "send": ["conversation_gate", "body_cap", "malformed", "unknown_conversation"],
    "continue": ["conversation_gate", "malformed", "unknown_conversation"],
    "code_session_first": ["code_key_check", "unknown_session", "malformed"],
}


def evaluate(request: dict) -> dict:
    order = CHECK_ORDER[request["route"]]
    unknown = set(request["failing"]) - set(order)
    if unknown:
        raise ValueError(f"checks {sorted(unknown)} are not made around the body read of {request['route']}")
    failing = [check for check in order if check in request["failing"]]
    return {"answeredBy": failing[0] if failing else None}
