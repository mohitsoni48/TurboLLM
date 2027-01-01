"""Judge of one classifier request handler's transcript (ERRS-C-013, ERRS-C-108), used on the drain checks.

Input: {"requests": [{"id": int, "kind": "load" | "frame" | "other"}] in the order sent,
        "answers": [{"id": int, "ok": bool, "error"?: str}] in the order written,
        "exit_status": int | null (null when the handler was driven without a process)}
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  missing_answer   a request has no answer
  extra_answer     an answer names no request, or a request is answered twice
  out_of_order     first answers are not in the order the requests were sent
  bad_exit         the process exited with a status other than 0
  frame_unloaded   a frame answered ok while no load had been answered ok before it
  no_error_text    an answer with ok false carries no error text
"""


def evaluate(case: dict) -> dict:
    sent = [request["id"] for request in case["requests"]]
    answered = [answer["id"] for answer in case["answers"]]
    violations = set()
    if set(sent) - set(answered):
        violations.add("missing_answer")
    if set(answered) - set(sent) or len(answered) != len(set(answered)):
        violations.add("extra_answer")
    first_answers = list(dict.fromkeys(answered))
    if first_answers != [request_id for request_id in sent if request_id in first_answers]:
        violations.add("out_of_order")
    if case["exit_status"] not in (0, None):
        violations.add("bad_exit")
    violations |= answer_violations(case)
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def answer_violations(case: dict) -> set[str]:
    kinds = {request["id"]: request["kind"] for request in case["requests"]}
    found, is_loaded = set(), False
    for answer in case["answers"]:
        kind = kinds.get(answer["id"])
        if kind == "frame" and answer["ok"] and not is_loaded:
            found.add("frame_unloaded")
        if kind == "load" and answer["ok"]:
            is_loaded = True
        if not answer["ok"] and not answer.get("error"):
            found.add("no_error_text")
    return found
