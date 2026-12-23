"""How a job handed to the image engine ends when the engine does not answer or refuses (CHEF-C-060 to CHEF-C-063,
CHEF-C-106). Output download failures keep today's handling and are not modelled.

Input: {"upload": "none" (no input image) | "accepted" | "unreachable" | {"refused": status},
        "prompt": "not_sent" | "unreachable" | "past_deadline" | {"refused": status} | "no_prompt_id" | "other_error",
        "delete_fails": bool}. "other_error" is an error of neither kind thrown while handing the job over.
Output: {"category": parent failure category, "deletes_upload": whether the daemon asks the engine to delete the
uploaded input, "log": the daemon log lines the failure writes, "reason_names": what the job's reason must name
for a refused upload (a refused prompt's reason is judged by chef_refusal_reason_judge)}.
"""
UNREACHABLE = {"unreachable", "past_deadline"}


def evaluate(case: dict) -> dict:
    upload, prompt = case["upload"], case.get("prompt", "not_sent")
    if upload == "unreachable":
        return outcome("backend_unreachable", False, [], [])
    if isinstance(upload, dict):
        return outcome("backend_failed", False, [], ["upload", str(upload["refused"])])
    deletes = upload == "accepted"
    log = ["failed_delete_names_upload"] if deletes and case.get("delete_fails") else []
    if isinstance(prompt, str) and prompt in UNREACHABLE:
        return outcome("backend_unreachable", deletes, log, [])
    if prompt == "other_error":
        return outcome("backend_failed", deletes, ["error_with_stack"] + log, [])
    return outcome("backend_failed", deletes, log, [])


def outcome(category: str, deletes_upload: bool, log: list, reason_names: list) -> dict:
    return {"category": category, "deletes_upload": deletes_upload, "log": log, "reason_names": reason_names}
