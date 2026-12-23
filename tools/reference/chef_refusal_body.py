"""The refusal body a chat route answers (CHEF-C-101), and the parent's body the media routes keep (MGEN-C-014).

Input: {"route": "chat" | "chat_before_change" | "media", "refusal": refusal}, where refusal is
  {"kind": "chat", "code": text, "message": text}, a refusal of the chat routes' own, or
  {"kind": "media", "category": parent category, "fields": [{"field", "rule"}], "capability": text, "machine": text,
   "detail": text}, a refusal of the media generation parent (fields, capability, machine and detail optional).
Output: the body: {"error": {...}}. "chat_before_change" is the body a chat route answered for a media refusal on the
base commit, which is the parent's body.
"""
from chef_spec_tables import fill, parent_string
from mgen_failure_reason import evaluate as parent_reason


def evaluate(case: dict) -> dict:
    refusal = case["refusal"]
    if refusal["kind"] == "chat":
        return {"error": {"code": refusal["code"], "message": refusal["message"]}}
    parent = parent_body(refusal)
    if case["route"] == "chat":
        return {"error": chat_media_error(parent["error"])}
    return parent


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
