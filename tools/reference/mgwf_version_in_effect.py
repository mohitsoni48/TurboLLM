"""Which version of a default workflow is in effect after an update (MGWF-C-005, MGWF-C-101).

Input: {"backend_ready": bool, "new": {"version", "readiness"} of the version the app ships,
        "kept": {"version", "readiness"} of the kept copy of the version last in effect, or null,
        "last_decision": the version decided while the backend was last ready, or null}.
Output: {"in_effect": version, "waiting": the shipped version still waiting for its models or null,
         "kept_after": the version the kept copy holds afterwards}.

The shipped version takes effect when it reads ready, when the kept copy does not read ready, or when there is no
kept copy; otherwise the kept copy stays in effect. While the backend is not ready the last decision is reused.
Taking effect replaces the kept copy.
"""


def evaluate(case: dict) -> dict:
    new, kept = case["new"], case["kept"]
    if not case["backend_ready"] and case["last_decision"] is not None:
        in_effect = case["last_decision"]
    elif new["readiness"] == "ready" or kept is None or kept["readiness"] != "ready":
        in_effect = new["version"]
    else:
        in_effect = kept["version"]
    takes_effect = in_effect == new["version"]
    return {"in_effect": in_effect, "waiting": None if takes_effect else new["version"],
            "kept_after": new["version"] if takes_effect else kept["version"]}
