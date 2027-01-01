"""Values and strings of media-generation/api, read from its spec so the API references never drift from it.

Parent values (`value:mgen.*`) are read through the parent's own wrapper, so a reference cites each value where the
spec declares it.
"""
from mgen_spec_tables import number as parent_number
from mgen_spec_tables import number_range as parent_number_range
from mgen_spec_tables import string_exists as parent_string_exists
from spec_tables import SpecTables

TABLES = SpecTables("media-generation/api/common.md")


def number(key: str) -> int:
    return parent_number(key) if key.startswith("mgen.") else TABLES.number(key)


def number_range(key: str) -> tuple[int, int]:
    return parent_number_range(key) if key.startswith("mgen.") else TABLES.number_range(key)


def word(key: str) -> str:
    return TABLES.value_text(key).strip("`")


def string_key(key: str) -> str:
    """The key itself, once the spec that owns it is known to declare it, so a vector never names a dropped string."""
    declared = parent_string_exists(key) if key.startswith("mgen.") else TABLES.string_exists(key)
    if not declared:
        raise KeyError(f"string:{key} is not declared")
    return key
