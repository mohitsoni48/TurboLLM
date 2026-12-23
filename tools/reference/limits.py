"""Reference for the step and unusable-reply limits (CU-C-005, CU-C-008.1, CU-C-012)."""

STEP_LIMIT = 50
INVALID_LIMIT = 3


def _expand(replies):
    for reply in replies:
        for _ in range(reply.get("repeat", 1)):
            yield reply


def evaluate(run):
    chosen = performed = unusable_in_a_row = 0

    def outcome(state, reason=None):
        return {"state": state, "reason": reason, "counted": chosen, "performed": performed}

    for reply in _expand(run["replies"]):
        if reply["kind"] == "unusable":
            unusable_in_a_row += 1
            if unusable_in_a_row == INVALID_LIMIT:
                return outcome("failed", "no-action")
            continue
        unusable_in_a_row = 0
        if reply["kind"] == "finish":
            return outcome("finished")
        if chosen == STEP_LIMIT:
            return outcome("failed", "step-limit")
        chosen += 1
        performed += reply.get("result", "done") == "done"
    return outcome("running")
