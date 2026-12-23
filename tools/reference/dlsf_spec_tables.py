"""Values and strings of downloads-safety, read from its spec so the references never drift from it.

The disk rule's margin is media-generation/workflows' `value:mgwf.download.disk_margin`, which downloads-safety cites.
"""
from fractions import Fraction

from spec_tables import SpecTables

DOWNLOADS_SAFETY = SpecTables("downloads-safety/common.md")
WORKFLOWS = SpecTables("media-generation/workflows/common.md")


def number(key: str) -> int:
    return DOWNLOADS_SAFETY.number(key)


def disk_margin() -> Fraction:
    """The margin as an exact fraction, so a boundary byte count is not lost to float rounding."""
    return Fraction(WORKFLOWS.value_text("mgwf.download.disk_margin"))


def require_string(key: str) -> str:
    """The key itself, once the spec's Strings table is known to declare it."""
    if not DOWNLOADS_SAFETY.string_exists(key):
        raise KeyError(f"string:{key} is not declared in downloads-safety/common.md")
    return key
