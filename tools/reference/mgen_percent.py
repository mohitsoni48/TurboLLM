"""Percent sent to clients (MGEN-C-040, MGEN-C-105): clamped so it never decreases, and never above 100.

Input: {"computed": [percent computed over the whole workflow after each backend report]}.
Output: {"sent": [percent sent after each report]}.
"""


def evaluate(job: dict) -> dict:
    sent, highest = [], 0.0
    for computed in job["computed"]:
        highest = min(100.0, max(highest, computed))
        sent.append(highest)
    return {"sent": sent}
