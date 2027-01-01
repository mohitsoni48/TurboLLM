"""The refusal body a chat route answers (CHEF-C-101), and the parent's body the media routes keep (MGEN-C-014).

Input: {"route": "chat" | "chat_before_change" | "media", "refusal": refusal}, where refusal is
  {"kind": "chat", "code": text, "message": text}, a refusal of the chat routes' own, or
  {"kind": "media", "category": parent category, "fields": [{"field", "rule"}], "capability": text, "machine": text,
   "detail": text}, a refusal of the media generation parent (fields, capability, machine and detail optional).
Output: the body: {"error": {...}}. "chat_before_change" is the body a chat route answered for a media refusal on the
base commit, which is the parent's body. With "show_status": true, a media refusal on a chat route also gives
"status" from the chat routes' own table (CHEF-C-011.9, CHEF-C-101): any category it does not name answers 503.
"""
from chef_spec_tables import fill, parent_string
from mgen_failure_reason import evaluate as parent_reason

CHAT_ROUTE_STATUS = {"invalid_input": 400, "permission_denied": 403, "queue_full": 429, "mode_not_served": 422}


def evaluate(case: dict) -> dict:
    refusal = case["refusal"]
    if refusal["kind"] == "chat":
        return {"error": {"code": refusal["code"], "message": refusal["message"]}}
    parent = parent_body(refusal)
    if case["route"] != "chat":
        return parent
    body = {"error": chat_media_error(parent["error"])}
    if case.get("show_status"):
        body["status"] = CHAT_ROUTE_STATUS.get(refusal["category"], 503)
    return body


def chat_media_error(parent: dict) -> dict:
    extras = {key: parent[key] for key in ("fields", "capability", "machine") if key in parent}
    return {"code": parent["category"], "message": parent["reason"], "category": parent["category"],
            "reason": parent["reason"], "reason_key": parent["code"], **extras}


def parent_body(refusal: dict) -> dict:
    category = refusal["category"]
    reason_key = parent_reason({"category": category, "detail": refusal.get("detail")})["reason_key"]
    fields = [field_body(field) for field in refusal.get("fields", [])]
    values = {"detail": refusal.get("detail", ""), "capability": refusal.get("capability", ""),
              "machine": refusal.get("machine", "")}
    reason = "; ".join(f["reason"] for f in fields) if fields else fill(parent_string(reason_key), values)
    error = {"category": category, "code": reason_key, "reason": reason}
    if fields:
        error["fields"] = fields
    for key in ("capability", "machine"):
        if refusal.get(key):
            error[key] = refusal[key]
    return {"error": error}


def field_body(field: dict) -> dict:
    reason = fill(parent_string("mgen.error.field_invalid"), {"field": field["field"], "rule": field["rule"]})
    return {"field": field["field"], "rule": field["rule"], "reason": reason}
