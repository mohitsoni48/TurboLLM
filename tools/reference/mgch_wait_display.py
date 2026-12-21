"""What a waiting message or a paused tool reply shows while the chat model is swapped out (MGCH-C-050, MGCH-C-052,
MGCH-C-056, MGCH-C-106, MGCH-A-005).

Input: {"wait": the parent's model wait state for the chat's model: {"waiting": bool, "phase": queue phase,
"jobs_left": count, "model": name}, "failures_ahead": reasons of jobs that failed while the message waited}.
Output: {"text": {"key", "args"} or null when the turn does not wait, "notices": failure notices, "ended": false}.
A failure ahead is a notice, never an end of the waiting turn.
"""
from mgch_spec_tables import chat_string, parent_string


def evaluate(turn: dict) -> dict:
    wait = turn["wait"]
    if not wait["waiting"]:
        return {"text": None, "notices": [], "ended": False}
    notices = [{"key": chat_string("mgch.wait.failed_ahead"), "args": {"reason": reason}}
               for reason in turn.get("failures_ahead", [])]
    return {"text": wait_text(wait), "notices": notices, "ended": False}


def wait_text(wait: dict) -> dict:
    if wait["phase"] == "reloading":
        return {"key": parent_string("mgen.stage.reloading"), "args": {"model": wait["model"]}}
    return {"key": parent_string("mgen.chat.waiting_for_media"), "args": {"count": wait["jobs_left"]}}
