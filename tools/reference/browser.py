"""Reference for which installed browser a run uses (CU-C-006, CU-C-007.5 to .10, CU-W-001, CU-M-001)."""

ORDER = {"windows": ["chrome", "edge", "chromium"]}
DEFAULT_ORDER = ["chrome", "chromium", "edge"]


def evaluate(machine):
    supported = [b for b in ORDER.get(machine["os"], DEFAULT_ORDER) if b in machine["installed"]]
    owner = machine.get("profile_browser")
    if not supported:
        return {"browser": None, "text": "no-browser"}
    if owner is None:
        return {"browser": supported[0], "text": None}
    if owner not in supported:
        return {"browser": None, "text": "browser-removed", "missing": owner}
    return {"browser": owner, "text": None}
