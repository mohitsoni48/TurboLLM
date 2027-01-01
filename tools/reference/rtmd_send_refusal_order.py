"""The send route's refusal order (RTMD-C-005), for RTMD-C-005.1: which check answers a body that fails several.

Input: {"failing": names of the checks the request fails, in any order}
Output: {"answeredBy": the earliest failing check in today's order, or null when none fails}
The order is the one RTMD-C-005 lists; each name stands for that check's recorded refusal in the corpus:
  body_cap, non_string_fields, forced_generation, field_types, reply_mode, voice_clips, clip_in_images,
  non_image_attachment, empty_message, unknown_conversation, upstream_refusal (unless held), model_capability,
  busy_chat
"""
REFUSAL_ORDER = [
    "body_cap", "non_string_fields", "forced_generation", "field_types", "reply_mode", "voice_clips",
    "clip_in_images", "non_image_attachment", "empty_message", "unknown_conversation", "upstream_refusal",
    "model_capability", "busy_chat",
]


def evaluate(request: dict) -> dict:
    unknown = set(request["failing"]) - set(REFUSAL_ORDER)
    if unknown:
        raise ValueError(f"unknown send checks: {sorted(unknown)}")
    failing = [check for check in REFUSAL_ORDER if check in request["failing"]]
    return {"answeredBy": failing[0] if failing else None}
