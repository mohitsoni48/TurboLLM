"""Which generate tools a chat turn offers the model, and what each says (MGCH-C-001, MGCH-C-008, MGCH-C-092,
MGCH-C-101, MGCH-C-113).

Input: {"chat_allows_tools": bool, "model_supports_tools": bool, "allowed_tools": list of tool names or null when the
chat keeps no per-chat list, "has_media_generate": bool for the turn's credential, "availability": the parent's
availability state, "earlier_in_turn": optional list of {"tool", "answer": "allowed" | "expired" | "declined"} for the
generate calls already answered in this turn, "earlier_turns": optional list of the same shape for calls of earlier
turns of the chat}.
Output: {"offered": {tool name: {"required": [...], "fields": [...], "note": the description's note}}}. Availability
never removes a tool; a tool expired or declined earlier in the same turn is withheld, and the set is not carried to
the next turn, so `earlier_turns` never removes a tool.
"""
from mgch_spec_tables import chat_value_text

COMMON_FIELDS = ["prompt", "size", "negative_prompt", "seed", "steps", "workflow", "input_image"]
TOOL_FIELDS = {
    "generate_image": COMMON_FIELDS,
    "generate_video": COMMON_FIELDS + ["length_s"],
}
UNRUN_ANSWERS = {"expired", "declined"}


def evaluate(turn: dict) -> dict:
    withheld = withheld_in_turn(turn.get("earlier_in_turn", []))
    note = chat_value_text("mgch.tool.shown_note")
    return {"offered": {name: {"required": ["prompt"], "fields": fields, "note": note}
                        for name, fields in TOOL_FIELDS.items()
                        if is_offered(name, turn) and name not in withheld}}


def withheld_in_turn(answered_calls: list[dict]) -> set[str]:
    return {call["tool"] for call in answered_calls if call["answer"] in UNRUN_ANSWERS}


def is_offered(tool: str, turn: dict) -> bool:
    if not (turn["chat_allows_tools"] and turn["model_supports_tools"] and turn["has_media_generate"]):
        return False
    allowed = turn["allowed_tools"]
    return allowed is None or tool in allowed
