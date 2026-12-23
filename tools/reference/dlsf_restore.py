"""The download list across a restart (DLSF-C-002, DLSF-C-102).

Input: {"check": "write", "rows": [{"id", "status"}]} -> {"listed": [ids]}: every row but done and cancelled ones,
       in creation order.
    or {"check": "restore", "list": [entries as written, any order], "part_sizes": {dest: bytes}}
       -> {"rows": [{"id", "status": "paused", "received": partial file length or 0, "total", and the entry's
          "group", "rescan" and "on_source_change" when it has them}]} oldest first by `createdAt`.
Entries keep the field names of the list the version before this refactor writes (`fileVersion`, `onSourceChange`).
"""
FINISHED = ("done", "cancelled")
GROUP_OPTIONS = {"group": "group", "rescan": "rescan", "onSourceChange": "on_source_change"}


def evaluate(case: dict) -> dict:
    if case["check"] == "write":
        return {"listed": [row["id"] for row in case["rows"] if row["status"] not in FINISHED]}
    entries = sorted(case["list"], key=lambda entry: entry["createdAt"])
    return {"rows": [restored(entry, case["part_sizes"]) for entry in entries]}


def restored(entry: dict, part_sizes: dict) -> dict:
    row = {"id": entry["id"], "status": "paused", "received": part_sizes.get(entry["dest"], 0), "total": entry["total"]}
    row.update({name: entry[field] for field, name in GROUP_OPTIONS.items() if field in entry})
    return row
