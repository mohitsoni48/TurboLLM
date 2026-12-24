"""Values and strings of media-generation/chat and of its parent, read from their specs so references never drift."""
from spec_tables import SpecTables

CHAT = SpecTables("media-generation/chat/common.md")
PARENT = SpecTables("media-generation/common.md")


def parent_range(key: str) -> tuple[int, int]:
    return PARENT.number_range(key)


def chat_string(key: str) -> str:
    """A `string:mgch.` key, refused when the chat spec does not declare it."""
    if not CHAT.string_exists(key):
        raise KeyError(f"string:{key} is not declared in media-generation/chat/common.md")
    return key


def parent_string(key: str) -> str:
    """A `string:mgen.` key, refused when the parent spec does not declare it."""
    if not PARENT.string_exists(key):
        raise KeyError(f"string:{key} is not declared in media-generation/common.md")
    return key


def chat_number(key: str) -> int:
    """A numeric `value:mgch.` key of the chat spec."""
    return CHAT.number(key)


def chat_value_text(key: str) -> str:
    """A text `value:mgch.` key of the chat spec, such as the note the model is given."""
    return CHAT.value_text(key)
