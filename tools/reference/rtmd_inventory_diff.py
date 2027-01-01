"""Comparison of two route inventories (RTMD-C-001.1): the method and path pairs registered for the routes in scope.

Input: {"base": [[method, path], ...] from the base commit, "after": [[method, path], ...] from the candidate}
Output: {"verdict": "pass" | "fail", "added": [...], "removed": [...]}: pairs in one list and not the other, as
"METHOD path" sorted; a pair registered a different number of times counts as added or removed once per extra.
Methods compare case-insensitively; paths compare exactly, parameter names included.
"""
from collections import Counter


def evaluate(inventories: dict) -> dict:
    base, after = pair_counts(inventories["base"]), pair_counts(inventories["after"])
    added, removed = sorted((after - base).elements()), sorted((base - after).elements())
    return {"verdict": "fail" if added or removed else "pass", "added": added, "removed": removed}


def pair_counts(pairs: list[list[str]]) -> Counter:
    return Counter(f"{method.upper()} {path}" for method, path in pairs)
