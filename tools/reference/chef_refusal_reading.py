"""What each web reader of a chat route refusal takes from its body: the code it branches on, the text the page shows,
and the fields it marks. The forced-send and part Retry readers show the same messages after CHEF-C-101 (CHEF-C-011.7);
the model-turn reader of a media refusal shows the parent's reason instead of the status fallback (CHEF-C-011.8).

Readers:
  forced_send   the forced send of the composer's `/image ` and `/video ` and of the generation panel: the code is
                `category`, else `code`; the text is `reason`, else `message`; the fields are `fields`.
  part_retry    a generation part's Retry: as forced_send.
  model_turn    a send, Regenerate or Save & Resend the model answers: the code is `code`; the text is `message`.
A missing code reads as "http_error" and a missing text as "Request failed with status <status>.".

Input: {"reader": name, "status": HTTP status, "body": the answered body}.
Output: {"code": text, "shown": text, "fields": [field names]}.
"""
READERS = {
    "forced_send": (("category", "code"), ("reason", "message")),
    "part_retry": (("category", "code"), ("reason", "message")),
    "model_turn": (("code",), ("message",)),
}


def evaluate(case: dict) -> dict:
    code_keys, text_keys = READERS[case["reader"]]
    error = case["body"].get("error", {})
    code = first_present(error, code_keys) or "http_error"
    shown = first_present(error, text_keys) or f"Request failed with status {case['status']}."
    fields = [entry["field"] for entry in error.get("fields", [])] if case["reader"] != "model_turn" else []
    return {"code": code, "shown": shown, "fields": fields}


def first_present(error: dict, keys: tuple) -> str | None:
    return next((error[key] for key in keys if error.get(key)), None)
