"""Values and strings of route-modules, read from its spec so the route-modules references never drift from it."""
from spec_tables import SpecTables

TABLES = SpecTables("route-modules/common.md")


def number(key: str) -> int:
    return TABLES.number(key)


def english(key: str) -> str:
    """The English text of `string:<key>`, without the table's surrounding whitespace."""
    return TABLES.rows["string"][key]
