"""Values and strings of media-generation/gallery, read from its spec so references never drift from it.

The per-file media limit is the parent's (`value:mgen.media.max_bytes`), read from the parent spec.
"""
from spec_tables import SpecTables

GALLERY = SpecTables("media-generation/gallery/common.md")
PARENT = SpecTables("media-generation/common.md")


def number(key: str) -> int:
    return GALLERY.number(key)


def media_max_bytes() -> int:
    return PARENT.number("mgen.media.max_bytes")


def string_exists(key: str) -> bool:
    return GALLERY.string_exists(key)


def string_text(key: str) -> str:
    return GALLERY.rows["string"][key]
