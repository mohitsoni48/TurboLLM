"""Values and strings of the media generation parent, read from its spec so references never drift from it."""
from spec_tables import SpecTables

TABLES = SpecTables("media-generation/common.md")


def number(key: str) -> int:
    return TABLES.number(key)


def number_range(key: str) -> tuple[int, int]:
    return TABLES.number_range(key)


def word_list(key: str) -> list[str]:
    return TABLES.word_list(key)


def string_exists(key: str) -> bool:
    return TABLES.string_exists(key)


def declared_string(key: str) -> str:
    """A `string:mgen.` key, refused when the parent spec does not declare it."""
    if not TABLES.string_exists(key):
        raise KeyError(f"string:{key} is not declared in media-generation/common.md")
    return key
