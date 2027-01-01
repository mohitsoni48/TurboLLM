"""Values of test-support, read from its spec so the references never drift from it."""
from spec_tables import SpecTables

TABLES = SpecTables("test-support/common.md")


def number(key: str) -> int:
    return TABLES.number(key)
