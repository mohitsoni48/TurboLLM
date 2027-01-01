"""Judge of a route's answer to a malformed body (RTMD-C-011, RTMD-C-106), applied to answers the flows capture.

Input: {"group": "chat" | "code" | "ext", "answer": {"status": number, "body": the parsed JSON body}}
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  status    the status is not 400
  envelope  the body has no `error` object
  code      error.code is not invalid_input
  message   error.message is not string:rtmd.error.malformed_json
  type      an External Chat API answer whose error.type is not invalid_request
Fields the spec leaves to the cited envelopes (request_id, retryable, param) are not judged here.
"""
from rtmd_spec_tables import english

MALFORMED_CODE = "invalid_input"
EXT_ERROR_TYPE = "invalid_request"


def evaluate(case: dict) -> dict:
    answer = case["answer"]
    violations = set() if answer["status"] == 400 else {"status"}
    error = answer["body"].get("error") if isinstance(answer["body"], dict) else None
    if not isinstance(error, dict):
        violations.add("envelope")
    else:
        violations |= error_violations(error, case["group"] == "ext")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def error_violations(error: dict, is_ext_envelope: bool) -> set[str]:
    found = set()
    if error.get("code") != MALFORMED_CODE:
        found.add("code")
    if error.get("message") != english("rtmd.error.malformed_json"):
        found.add("message")
    if is_ext_envelope and error.get("type") != EXT_ERROR_TYPE:
        found.add("type")
    return found
