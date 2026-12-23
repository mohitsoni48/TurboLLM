"""How a turn treats one tool call's argument text (CHEF-C-020, CHEF-C-021, CHEF-C-102).

Input: {"tool": tool name, "text": argument text} or {"tool", "text": {"prefix": text, "repeat": text, "times": n}}.
Output: {"runs": true, "args": the parsed value} when the text is empty (no arguments) or parses as JSON;
{"runs": false, "result": `string:chef.tool.args_not_json` with the tool and the text cut to
`value:chef.tool_args.excerpt_chars` characters filled in, and `{detail}` left for the parser's own message}.
A value that parses but is not an object is passed on as today (out of scope).
"""
import json

from chef_spec_tables import feature_string, fill, number


def evaluate(call: dict) -> dict:
    text = argument_text(call["text"])
    if text == "":
        return {"runs": True, "args": {}}
    try:
        return {"runs": True, "args": json.loads(text, parse_constant=refuse_constant)}
    except ValueError:
        excerpt = text[:number("chef.tool_args.excerpt_chars")]
        return {"runs": False, "result": fill(feature_string("chef.tool.args_not_json"),
                                              {"tool": call["tool"], "excerpt": excerpt})}


def argument_text(text) -> str:
    if isinstance(text, str):
        return text
    return text["prefix"] + text["repeat"] * text["times"]


def refuse_constant(name: str):
    raise ValueError(f"{name} is not JSON")
