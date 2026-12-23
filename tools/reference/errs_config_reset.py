"""Expected start of the daemon on one config file's text (ERRS-C-017), used to judge flow:errs-config-not-object.

Input: {"text": the config file's text as stored}
Output: {"outcome": "loaded" | "reset", "backup_written": bool, "starts": true}
A text that is not valid JSON (today's reset) or whose JSON value is not an object (`null`, a number, text, `true`,
`false` or a list, ERRS-C-017.4) is backed up and reset to the defaults; an object is loaded. The daemon starts either
way.
"""
import json


def evaluate(case: dict) -> dict:
    is_reset = not is_object(case["text"])
    return {"outcome": "reset" if is_reset else "loaded", "backup_written": is_reset, "starts": True}


def is_object(text: str) -> bool:
    try:
        return isinstance(json.loads(text), dict)
    except ValueError:
        return False
