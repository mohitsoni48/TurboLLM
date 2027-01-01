"""How a route in scope reads its request body (RTMD-C-106, Terms "Malformed body"), for RTMD-C-005.3 and RTMD-C-011.

Input: {"body": the body as text, or null when the request has none,
        "declaredLength": the Content-Length header as a number, or null when absent (a chunked body),
        "cap": the reader's byte cap, or null for the uncapped reader}
Output: {"reading": "value" | "empty" | "malformed" | "too_large"} plus "value" for value and empty:
  too_large  only the capped reader: a declared length over the cap (the body is never read), or a body without a
             declared length that runs past the cap. Checked before parsing, so it wins over malformed.
  empty      no body, or a zero-length one: read as {} as today.
  malformed  one or more bytes that do not parse as strict JSON (whitespace only, NaN, trailing text included).
  value      anything that parses. A non-object value (null, an array, a number, a string) is read here, but the
             route's answer to it is not pinned by the spec.
"""
import json

EMPTY_BODY_VALUE: dict = {}


def evaluate(request: dict) -> dict:
    body = request["body"]
    if is_over_cap(body, request["declaredLength"], request["cap"]):
        return {"reading": "too_large"}
    if not body:
        return {"reading": "empty", "value": EMPTY_BODY_VALUE}
    try:
        return {"reading": "value", "value": json.loads(body, parse_constant=refuse_non_json_constant)}
    except ValueError:
        return {"reading": "malformed"}


def is_over_cap(body: str | None, declared_length: int | None, cap: int | None) -> bool:
    if cap is None:
        return False
    if declared_length is not None:
        return declared_length > cap
    return body is not None and len(body.encode("utf-8")) > cap


def refuse_non_json_constant(name: str):
    raise ValueError(f"{name} is not JSON")
