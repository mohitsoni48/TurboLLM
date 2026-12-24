"""Reference for which element a written name acts on (CU-C-008)."""
import re

BRACKETED = re.compile(r"\[(.*)\]", re.DOTALL)


def evaluate(request):
    written = request["written"]
    shown = BRACKETED.fullmatch(written)
    name = shown.group(1) if shown else written
    return {"acts_on": name if name in request["page"] else None}
