"""Counts worded for their number (MGGL-C-062, MGGL-C-063, MGGL-C-109): a string with a count has one form per plural
category of the locale, written `one: … / other: …` in the spec's English table, and the form is chosen by the plural
category of the number it shows, never by adding a suffix. The same text serves the screen and the live region.

English categories (the locale rules' `en`): `one` for the integer 1, `other` for every other number, 0 included.

Input: {"key": a count string's key, "params": the placeholders, numbers as numbers; the plural number is `count`, or
        `seconds` for `string:mggl.tile.duration`}.
Output: {"category": "one" | "other", "text": the English form with its placeholders filled, numbers in en-US format}.
A key whose text has no `one:` and `other:` form is refused, so a count string written without its forms fails.
"""
import re

from mggl_spec_tables import string_text

PLURAL_FORMS = re.compile(r"^one: (?P<one>.+?) / other: (?P<other>.+)$")
PLACEHOLDER = re.compile(r"\{(\w+)\}")
PLURAL_NUMBER_NAMES = ("count", "seconds")


def evaluate(request: dict) -> dict:
    params = request["params"]
    category = english_category(plural_number(params))
    return {"category": category, "text": filled(forms_of(request["key"])[category], params)}


def plural_number(params: dict) -> float:
    for name in PLURAL_NUMBER_NAMES:
        if name in params:
            return params[name]
    raise ValueError(f"no plural number among {sorted(params)}")


def english_category(number: float) -> str:
    return "one" if number == 1 and float(number).is_integer() else "other"


def forms_of(key: str) -> dict:
    match = PLURAL_FORMS.match(string_text(key))
    if not match:
        raise ValueError(f"string:{key} has no one and other forms")
    return {"one": match.group("one"), "other": match.group("other")}


def filled(template: str, params: dict) -> str:
    return PLACEHOLDER.sub(lambda placeholder: shown(params[placeholder.group(1)]), template)


def shown(value) -> str:
    return f"{value:,}" if isinstance(value, (int, float)) and not isinstance(value, bool) else str(value)
