"""Which observation a waiting message shows when polls and events both arrive (MGCH-C-051, MGCH-C-106).

Input: {"observations": in arrival order, each {"source": "poll" | "event", "observed_at": the parent's change sequence
the observation reflects, "jobs_left": count, "phase": queue phase}}.
Output: {"shown": the jobs_left and phase of the newest observation, never an older one that arrived later}.
"""


def evaluate(waiting: dict) -> dict:
    newest = max(waiting["observations"], key=lambda observation: observation["observed_at"])
    return {"shown": {"jobs_left": newest["jobs_left"], "phase": newest["phase"]}}
