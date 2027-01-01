"""The name prefill, name rule and per-mode limit of an import, and the name rule of a rename (MGWF-C-040).

Input: {"action": "import", "file_name": chosen file's name, "mode": mode, "name": the name saved (null keeps the
        prefill), "names_in_mode": names of the mode's other workflows, default included, "imported_in_mode": count
        kept}
    or {"action": "rename", "mode": mode, "name": the new name, "names_in_mode": names of the mode's other workflows}.
Output: {"prefill": text, "result": "accepted"} or {"prefill", "result": "refused", "message", "params"}; a rename has
        no prefill. Names are unique within a mode ignoring letter case.
"""
from pathlib import PurePosixPath

from mgwf_spec_tables import number


def evaluate(case: dict) -> dict:
    if case["action"] == "rename":
        return {"result": "accepted"} if is_allowed_name(case) else name_refusal(case, {})
    prefill = {"prefill": PurePosixPath(case["file_name"]).stem}
    if case["name"] is None:
        case = {**case, "name": prefill["prefill"]}
    if case["imported_in_mode"] >= number("mgwf.import.max_per_mode"):
        return {**prefill, "result": "refused", "message": "mgwf.import.error.limit",
                "params": {"mode": case["mode"], "max": number("mgwf.import.max_per_mode")}}
    return {**prefill, "result": "accepted"} if is_allowed_name(case) else name_refusal(case, prefill)


def is_allowed_name(case: dict) -> bool:
    name = case["name"]
    taken = {other.casefold() for other in case["names_in_mode"]}
    return 1 <= len(name) <= number("mgwf.name.max_chars") and name.casefold() not in taken


def name_refusal(case: dict, prefill: dict) -> dict:
    return {**prefill, "result": "refused", "message": "mgwf.import.error.name",
            "params": {"mode": case["mode"], "max": number("mgwf.name.max_chars")}}
