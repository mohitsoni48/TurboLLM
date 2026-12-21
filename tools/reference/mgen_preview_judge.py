"""Judge of one subscriber's preview delivery log (MGEN-C-042, MGEN-C-105), used on logs the flows capture.

Input: {"arrived": [{"frame", "at_ms"}] from the backend, "delivered": [{"frame", "at_ms"}] to the subscriber}.
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  rate      more than value:mgen.preview.max_per_s deliveries inside some one-second window
  stale     a delivered frame was not the newest one arrived at its delivery time (a backlog)
  unknown   a delivered frame never arrived, or was delivered before it arrived
  duplicate a frame delivered twice
"""
from mgen_spec_tables import number

WINDOW_MS = 1000


def evaluate(log: dict) -> dict:
    arrivals = {entry["frame"]: entry["at_ms"] for entry in log["arrived"]}
    delivered = sorted(log["delivered"], key=lambda entry: entry["at_ms"])
    violations = set()
    if exceeds_rate([entry["at_ms"] for entry in delivered], number("mgen.preview.max_per_s")):
        violations.add("rate")
    seen = set()
    for entry in delivered:
        violations |= delivery_violations(entry, arrivals, seen)
        seen.add(entry["frame"])
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def exceeds_rate(times: list[int], max_per_window: int) -> bool:
    return any(sum(1 for other in times if start <= other < start + WINDOW_MS) > max_per_window for start in times)


def delivery_violations(entry: dict, arrivals: dict, seen: set) -> set[str]:
    frame, at_ms = entry["frame"], entry["at_ms"]
    if frame in seen:
        return {"duplicate"}
    if frame not in arrivals or arrivals[frame] > at_ms:
        return {"unknown"}
    newest = max((f for f, arrived in arrivals.items() if arrived <= at_ms), key=lambda f: arrivals[f])
    return set() if arrivals[newest] == arrivals[frame] else {"stale"}
