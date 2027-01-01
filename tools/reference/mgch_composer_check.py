"""The composer's local check of a leading `/image` or `/video` command before sending (MGCH-C-011, MGCH-C-107).

The composer only suggests and checks; the chat API decides what a send means (mgch_send_route).
Input: {"text": the composer text as typed, "image_count": images attached in the composer}.
Output: {"sends": bool} plus, when nothing is sent, {"notice": {"key": string key, "command": the command}}.
"""
import re

from mgch_spec_tables import chat_string

LEADING_COMMAND = re.compile(r"^/(image|video)(?:\s+(.*))?$", re.DOTALL)


def evaluate(composer: dict) -> dict:
    command = LEADING_COMMAND.match(composer["text"])
    if not command:
        return {"sends": True}
    name, prompt = f"/{command.group(1)}", (command.group(2) or "").strip()
    if not prompt:
        return {"sends": False, "notice": {"key": chat_string("mgch.command.needs_prompt"), "command": name}}
    if composer["image_count"] > 1:
        return {"sends": False, "notice": {"key": chat_string("mgch.input.one_image"), "command": name}}
    return {"sends": True}
