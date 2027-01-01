"""What Retry and Regenerate submit for a generation part (MGCH-C-034, MGCH-C-080, MGCH-C-104, MGCH-C-111).

Input: {"action": "retry" | "regenerate", "part": {"forced": bool, "requested": the requested fields and input stored
with the part, "origin": the message version holding it, "request_key"}, "new_version": the reply version a
regenerate makes}.
Output: {"submits": requested fields or null when the model decides, "origin": origin of new jobs, "calls_model": bool,
"new_request_key": bool, "replaces_part_job": bool}. An empty seed stays empty, so the backend draws a new one.
"""


def evaluate(request: dict) -> dict:
    part = request["part"]
    if request["action"] == "retry":
        return {"submits": dict(part["requested"]), "origin": part["origin"], "calls_model": False,
                "new_request_key": True, "replaces_part_job": True}
    if part["forced"]:
        return {"submits": dict(part["requested"]), "origin": request["new_version"], "calls_model": False,
                "new_request_key": True, "replaces_part_job": False}
    return {"submits": None, "origin": request["new_version"], "calls_model": True,
            "new_request_key": True, "replaces_part_job": False}
