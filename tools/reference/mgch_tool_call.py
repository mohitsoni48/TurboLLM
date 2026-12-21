"""The job mode and approval text of one generate tool call (MGCH-C-001, MGCH-C-002, MGCH-C-101).

Input: {"tool": "generate_image" or "generate_video", "arguments": the call's fields}.
Output: {"mode": the parent's job mode, "approval": the `mgch.tool.` string key shown in the approval bar}.
The mode follows from the tool and whether `input_image` is present.
"""
from mgch_spec_tables import chat_string

CALLS = {
    ("generate_image", False): ("text_to_image", "mgch.tool.approval_image"),
    ("generate_image", True): ("image_to_image", "mgch.tool.approval_edit"),
    ("generate_video", False): ("text_to_video", "mgch.tool.approval_video"),
    ("generate_video", True): ("image_to_video", "mgch.tool.approval_animate"),
}


def evaluate(call: dict) -> dict:
    has_input_image = bool(call["arguments"].get("input_image"))
    mode, approval = CALLS[(call["tool"], has_input_image)]
    return {"mode": mode, "approval": chat_string(approval)}
