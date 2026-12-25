"""Whether a no-answer notice's text holds only what the user reads (CHEF-C-098.11, string:chef.reply.empty).

Input:
    {"text": the notice text as shown} or {"string_key": a key of the feature's Strings table, read from the spec}
Output:
    {"acceptable": bool, "findings": the rules the text breaks, in the order below}

Rules: the text names no setting the user could be told to raise ("Max response tokens", "Settings"), and holds no
drafting note ("(Assumption"). Matching ignores letter case, so "settings" is found too.
"""
from chef_spec_tables import feature_string

FORBIDDEN = (
    ("names_max_response_tokens", "max response tokens"),
    ("names_settings", "settings"),
    ("holds_drafting_note", "(assumption"),
)


def evaluate(case: dict) -> dict:
    text = notice_text(case)
    findings = [rule for rule, phrase in FORBIDDEN if phrase in text.casefold()]
    return {"acceptable": not findings, "findings": findings}


def notice_text(case: dict) -> str:
    if "string_key" in case:
        return feature_string(case["string_key"])
    return case["text"]
