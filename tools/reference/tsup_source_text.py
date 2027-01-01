"""Test source with its comments blanked, line breaks kept, so a scanner's match maps to its source line."""
import re

BLOCK_COMMENT = re.compile(r"/\*.*?\*/", re.DOTALL)
LINE_COMMENT = re.compile(r"(^|[\s;{}(),])//[^\n]*")


def without_comments(source: str) -> str:
    blanked = BLOCK_COMMENT.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), source)
    return LINE_COMMENT.sub(lambda m: m.group(1), blanked)


def line_of(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1
