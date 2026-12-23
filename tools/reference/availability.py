"""Reference for whether Computer is offered and Start is available (CU-C-001, 003, 004, 006, A-001, L-001)."""


def evaluate(state):
    if state["platform"] == "android" or not state["setting"]:
        return {"offered": False, "start_available": False, "texts": []}
    model = state["primary_model"]
    blockers = []
    if model is None or not model["chat"]:
        blockers.append("no-model")
    if state["platform"] == "linux" and not state["desktop"]:
        blockers.append("no-desktop")
    if not state["browsers"]:
        blockers.append("no-browser")
    elif state.get("profile_browser") not in (None, *state["browsers"]):
        blockers.append("browser-removed")
    warnings = ["no-vision"] if model and model["chat"] and not model["vision"] else []
    return {"offered": True, "start_available": not blockers, "texts": sorted(blockers + warnings)}
