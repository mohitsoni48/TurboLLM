"""What the unified chat API does with one sent message (MGCH-C-010, MGCH-C-020, MGCH-C-023, MGCH-C-103).

Input: {"text", "output": "auto" | "image" | "video" (absent means auto), "image_count": attached images,
"has_media_generate": bool for the credential}.
Output: {"route": "model"} when the chat model answers; {"route": "forced", "mode", "prompt", "stored": [...]} for a
forced generation; {"route": "refused", "category", "field"?, "stored": []} when the parent's checks refuse it, in
which case nothing is stored. Setup refusals are the setup card's (mgch_setup_card) and are not modelled here.
"""
import re

LEADING_COMMAND = re.compile(r"^/(image|video)(?:\s+(.*))?$", re.DOTALL)
MODES = {("image", False): "text_to_image", ("image", True): "image_to_image",
         ("video", False): "text_to_video", ("video", True): "image_to_video"}
STORED_ON_ACCEPT = ["user_message", "assistant_reply_with_one_generation_part"]


def evaluate(message: dict) -> dict:
    kind, prompt = forced_kind(message)
    if kind is None:
        return {"route": "model"}
    if not message["has_media_generate"]:
        return refused("permission_denied")
    if not prompt:
        return refused("invalid_input", "prompt")
    if message["image_count"] > 1:
        return refused("invalid_input", "input_image")
    mode = MODES[(kind, message["image_count"] == 1)]
    return {"route": "forced", "mode": mode, "prompt": prompt, "stored": STORED_ON_ACCEPT}


def forced_kind(message: dict) -> tuple[str | None, str]:
    output = message.get("output", "auto")
    if output in ("image", "video"):
        return output, message["text"].strip()
    command = LEADING_COMMAND.match(message["text"])
    if command:
        return command.group(1), (command.group(2) or "").strip()
    return None, ""


def refused(category: str, field: str | None = None) -> dict:
    answer = {"route": "refused", "category": category, "stored": []}
    if field:
        answer["field"] = field
    return answer
