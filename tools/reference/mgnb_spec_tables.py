"""Values and strings of media-generation/nsfw-blur, read from its spec so the references never drift from it."""
from spec_tables import SpecTables

TABLES = SpecTables("media-generation/nsfw-blur/common.md")


def number(key: str) -> int:
    return TABLES.number(key)


def ratio(key: str) -> float:
    """A fractional value such as `value:mgnb.threshold` (0.5), which SpecTables.number reads as whole numbers only."""
    return float(TABLES.value_text(key))


def string_exists(key: str) -> bool:
    return TABLES.string_exists(key)
