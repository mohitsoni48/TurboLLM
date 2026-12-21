"""Which generate tools a chat turn offers the model (MGCH-C-001, MGCH-C-101).

Input: {"chat_allows_tools": bool, "model_supports_tools": bool, "allowed_tools": list of tool names or null when the
chat keeps no per-chat list, "has_media_generate": bool for the turn's credential, "availability": the parent's
availability state}.
Output: {"offered": {tool name: {"required": [...], "fields": [...]}}}. Availability never removes a tool.
"""
COMMON_FIELDS = ["prompt", "size", "negative_prompt", "seed", "steps", "workflow", "input_image"]
TOOL_FIELDS = {
    "generate_image": COMMON_FIELDS,
    "generate_video": COMMON_FIELDS + ["length_s"],
}


def evaluate(turn: dict) -> dict:
    return {"offered": {name: {"required": ["prompt"], "fields": fields}
                        for name, fields in TOOL_FIELDS.items() if is_offered(name, turn)}}


def is_offered(tool: str, turn: dict) -> bool:
    if not (turn["chat_allows_tools"] and turn["model_supports_tools"] and turn["has_media_generate"]):
        return False
    allowed = turn["allowed_tools"]
    return allowed is None or tool in allowed
