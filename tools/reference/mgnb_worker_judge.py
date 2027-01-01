"""Judge of a captured judge-worker log on one media host (MGNB-C-101, MGNB-C-010), used on logs the flows capture.

Input: {
  "items": [{"id", "created_at", "available_ms"}]  every item the host holds, with its created time (the order key)
                                                    and when it was stored or registered (0 when already there),
  "deleted": {"<id>": at_ms},
  "wanted": [[from_ms, to_ms or null]]             when judging was wanted (setting on or a judge request),
  "runs": [{"id", "start_ms", "end_ms"}]           when the worker judged each item,
  "writes": [{"id", "at_ms", "verdict"}]           each final verdict write,
  "end_ms": end of the capture, taken once the worker is idle
}
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  overlap               a run started before the previous one ended (one item at a time)
  unwanted_start        a run started while judging was not wanted
  not_newest            a run started while a newer waiting item (by created time) was not judged yet
  judged_twice          an item was run more than once
  rewritten             an item got more than one final verdict
  written_after_delete  a verdict was written at or after the item's deletion
  write_outside_run     a verdict was written outside a run of that item
  left_pending          judging was still wanted at the end, yet an item that is not deleted has no verdict
"""


def evaluate(log: dict) -> dict:
    runs = sorted(log["runs"], key=lambda run: run["start_ms"])
    violations = schedule_violations(log, runs) | write_violations(log, runs)
    if is_wanted(log["wanted"], log["end_ms"]) and unjudged_items(log, log["end_ms"]):
        violations.add("left_pending")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def schedule_violations(log: dict, runs: list[dict]) -> set[str]:
    violations, created = set(), {item["id"]: item["created_at"] for item in log["items"]}
    run_ids = [run["id"] for run in runs]
    if len(run_ids) != len(set(run_ids)):
        violations.add("judged_twice")
    started = set()
    for previous, run in zip([None] + runs, runs):
        if previous and run["start_ms"] < previous["end_ms"]:
            violations.add("overlap")
        if not is_wanted(log["wanted"], run["start_ms"]):
            violations.add("unwanted_start")
        waiting = unjudged_items(log, run["start_ms"]) - started - {run["id"]}
        if any(created[other] > created[run["id"]] for other in waiting):
            violations.add("not_newest")
        started.add(run["id"])
    return violations


def write_violations(log: dict, runs: list[dict]) -> set[str]:
    violations, written = set(), set()
    for write in log["writes"]:
        item_id, at_ms = write["id"], write["at_ms"]
        if item_id in written:
            violations.add("rewritten")
        written.add(item_id)
        if item_id in log["deleted"] and at_ms >= log["deleted"][item_id]:
            violations.add("written_after_delete")
        if not any(run["id"] == item_id and run["start_ms"] <= at_ms <= run["end_ms"] for run in runs):
            violations.add("write_outside_run")
    return violations


def unjudged_items(log: dict, at_ms: int) -> set[str]:
    """Items stored by at_ms, not deleted by then, with no verdict written by then."""
    written = {write["id"] for write in log["writes"] if write["at_ms"] <= at_ms}
    return {item["id"] for item in log["items"]
            if item["available_ms"] <= at_ms and item["id"] not in written
            and log["deleted"].get(item["id"], at_ms + 1) > at_ms}


def is_wanted(intervals: list, at_ms: int) -> bool:
    return any(start <= at_ms and (end is None or at_ms < end) for start, end in intervals)
