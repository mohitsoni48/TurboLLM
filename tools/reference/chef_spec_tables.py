"""Values and strings of chat-engine-fixes and of the media generation parent it cites, read from their specs."""
from spec_tables import SpecTables

FEATURE = SpecTables("chat-engine-fixes/common.md")
PARENT = SpecTables("media-generation/common.md")


def number(key: str) -> int:
    return FEATURE.number(key)


def feature_string(key: str) -> str:
    return FEATURE.rows["string"][key]


def parent_string(key: str) -> str:
    return PARENT.rows["string"][key]


def fill(template: str, values: dict) -> str:
    """The template with each `{name}` it names replaced, left to right, so a value is never filled twice."""
    text = template
    for name, value in values.items():
        text = text.replace("{" + name + "}", value, 1)
    return text
