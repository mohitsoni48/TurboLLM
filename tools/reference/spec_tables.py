"""Values and strings declared by one feature's spec file, so a feature's references never drift from its spec.

A feature's reference module wraps this with its own spec path, for example:

    from spec_tables import SpecTables
    TABLES = SpecTables("media-generation/common.md")
    TABLES.number("mgen.queue.max_jobs")

Rows are read from `| \\`value:key\\` | text | ... |` and `| \\`string:key\\` | text | ... |` tables. A value that
cites another value (`| \\`value:a\\` | \\`value:b\\` | ... |`) resolves to the cited value's text.
"""
import re
from functools import cached_property
from pathlib import Path

SPECS_ROOT = Path(__file__).resolve().parents[2] / "specs"
TABLE_ROW = re.compile(r"^\|\s*`(value|string):([A-Za-z0-9_.-]+)`\s*\|\s*(.*?)\s*\|")
VALUE_CITATION = re.compile(r"^`value:([A-Za-z0-9_.-]+)`$")
RANGE = re.compile(r"^(?:min\s+)?(\d+)(?:\s+to\s+|,\s*max\s+)(\d+)$")


class SpecTables:
    def __init__(self, spec_relative_to_specs: str):
        self.spec = SPECS_ROOT / spec_relative_to_specs

    @cached_property
    def rows(self) -> dict[str, dict[str, str]]:
        tables = {"value": {}, "string": {}}
        for line in self.spec.read_text(encoding="utf-8").splitlines():
            row = TABLE_ROW.match(line)
            if row:
                tables[row.group(1)][row.group(2)] = row.group(3)
        return tables

    def value_text(self, key: str) -> str:
        text = self.rows["value"][key]
        cited = VALUE_CITATION.match(text)
        return self.value_text(cited.group(1)) if cited else text

    def number(self, key: str) -> int:
        return int(self.value_text(key))

    def number_range(self, key: str) -> tuple[int, int]:
        """`min 1, max 30` and `1 to 150` forms."""
        text = self.value_text(key)
        bounds = RANGE.match(text)
        if not bounds:
            raise ValueError(f"value:{key} is not a range: {text!r}")
        return int(bounds.group(1)), int(bounds.group(2))

    def word_list(self, key: str) -> list[str]:
        return [word.strip() for word in self.value_text(key).split(",")]

    def string_exists(self, key: str) -> bool:
        return key in self.rows["string"]
