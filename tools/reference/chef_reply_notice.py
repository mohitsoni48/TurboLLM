"""Whether a reply is marked as ending with no answer and shows `string:chef.reply.empty` (CHEF-C-098, CHEF-C-115).

Input:
    {"ending": "on_own" | "stopped" | "failed" | "waiting" | "streaming",
     "content": the reply's stored content after the extra pass, if one ran (may hold <think> blocks),
     "has_generation_part": bool,
     "limited_by": optional, what ended the reply; it never changes the notice (CHEF-C-098.11)}
Output:
    {"marked": bool, "shown_text": the text the reply's text area shows, or null when it shows none,
     "stored_content": the content stored and sent to the model on the next turn}

Visible text is the content with every <think>...</think> block removed and trimmed, as the extra pass's trigger
judges it today.
"""
import re

from chef_spec_tables import feature_string

THINK_BLOCK = re.compile(r"<think>[\s\S]*?</think>", re.IGNORECASE)


def evaluate(case: dict) -> dict:
    visible = THINK_BLOCK.sub("", case["content"]).strip()
    marked = case["ending"] == "on_own" and not visible and not case["has_generation_part"]
    if marked:
        shown = feature_string("chef.reply.empty")
    else:
        shown = visible or None
    return {"marked": marked, "shown_text": shown, "stored_content": case["content"]}
