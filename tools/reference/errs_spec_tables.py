"""Values of error-surfacing, read from its spec so the references never drift from it."""
from spec_tables import SpecTables

TABLES = SpecTables("error-surfacing/common.md")


def number(key: str) -> int:
    return TABLES.number(key)
