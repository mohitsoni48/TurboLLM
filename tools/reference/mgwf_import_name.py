"""The name prefill, name rule and per-mode limit of an import (MGWF-C-040).

Input: {"file_name": chosen file's name, "mode": mode, "name": the name saved (null keeps the prefill),
        "names_in_mode": names of the mode's other workflows, default included, "imported_in_mode": count kept}.
Output: {"prefill": text, "result": "accepted"} or {"prefill", "result": "refused", "message", "params"}.
"""
from pathlib import PurePosixPath

from mgwf_spec_tables import number


def evaluate(case: dict) -> dict:
    prefill = PurePosixPath(case["file_name"]).stem
    name = prefill if case["name"] is None else case["name"]
    if case["imported_in_mode"] >= number("mgwf.import.max_per_mode"):
        return refused(prefill, "mgwf.import.error.limit", mode=case["mode"], max=number("mgwf.import.max_per_mode"))
    if not 1 <= len(name) <= number("mgwf.name.max_chars") or name in case["names_in_mode"]:
        return refused(prefill, "mgwf.import.error.name", mode=case["mode"], max=number("mgwf.name.max_chars"))
    return {"prefill": prefill, "result": "accepted"}


def refused(prefill: str, message: str, **params) -> dict:
    return {"prefill": prefill, "result": "refused", "message": message, "params": params}
