"""TSUP-C-030.1: reads of a production object's private member through a type cast.

Input: {"source": text, "private_members": [member names declared private, protected or `#` on the production
class of an object the source casts]}. A cast read is `as unknown as { <member>: ... }` (the member named in the
cast's object type) or `(x as any).<member>`. Comments are ignored.
Output: {"findings": [{"line": n, "member": name}]} by line.
"""
import re

from tsup_source_text import line_of, without_comments


def evaluate(request: dict) -> dict:
    text = without_comments(request["source"])
    findings = []
    for member in request["private_members"]:
        name = re.escape(member)
        cast_type = re.compile(rf"as\s+unknown\s+as\s+\{{[^}}]*?(?<![\w$]){name}\??\s*:")
        cast_any = re.compile(rf"as\s+any\s*\)\s*\.\s*{name}(?![\w$])")
        findings += [{"line": line_of(text, m.start()), "member": member}
                     for pattern in (cast_type, cast_any) for m in pattern.finditer(text)]
    return {"findings": sorted(findings, key=lambda f: (f["line"], f["member"]))}
