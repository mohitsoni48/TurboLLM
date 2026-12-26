"""Reference for a move of the agent's tab while the run waits for the user (CU-C-022.8, .12 to .15)."""
import sys
from pathlib import Path

sys.path.append(str(Path(__file__).parent))
import navigation  # noqa: E402

NO_OWN_ADDRESSES = {"app_port": 6996, "engine_ports": [], "published_hosts": [], "machine_names": []}


def _is_the_users(move):
    if move["by"] == "user-typed":
        return not move["page_can_move_unannounced"]
    return move["by"] == "history" and move["went_there_or_let_onto"]


def evaluate(move):
    decision = navigation.evaluate({**move, "own": NO_OWN_ADDRESSES})["decision"]
    return {"decision": "ask" if decision == "ask" and not _is_the_users(move) else "load"}
