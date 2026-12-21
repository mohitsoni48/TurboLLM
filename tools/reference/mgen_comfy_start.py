"""What happens when jobs reach the front of the queue while ComfyUI does not answer (MGEN-C-003, MGEN-C-110).

Input: {"is_local": bool, "start_command": text, "working_folder": text, "program_exists": bool,
        "folder_exists": bool, "answers_after_s": seconds after the start until ComfyUI answers, or null for never,
        "jobs": jobs queued behind one another while ComfyUI does not answer}.
Output: {"start_attempts": 0 | 1, "processes_started": 0 | 1, "outcomes": one per job, "rendering" or
         "failed:<category>", "waits_for_start_timeout": whether the first job ends only once
         `value:mgen.backend.start_timeout_s` has passed}.
A start is attempted only when the address is on this machine and both fields are set; otherwise every job fails
unreachable at once and nothing is run. A command that cannot be run (its program or working folder does not exist)
fails at once without waiting for `value:mgen.backend.start_timeout_s`. At most one start is attempted per queue run,
and jobs behind a failed start fail with the same category.
"""
from mgen_spec_tables import number

START_TIMEOUT_S = number("mgen.backend.start_timeout_s")


def evaluate(scenario: dict) -> dict:
    jobs = scenario["jobs"]
    if not can_start(scenario):
        return {"start_attempts": 0, "processes_started": 0, "outcomes": ["failed:backend_unreachable"] * jobs,
                "waits_for_start_timeout": False}
    if not (scenario["program_exists"] and scenario["folder_exists"]):
        return {"start_attempts": 1, "processes_started": 0, "outcomes": ["failed:backend_start_failed"] * jobs,
                "waits_for_start_timeout": False}
    if answers_in_time(scenario["answers_after_s"]):
        return {"start_attempts": 1, "processes_started": 1, "outcomes": ["rendering"] * jobs,
                "waits_for_start_timeout": False}
    return {"start_attempts": 1, "processes_started": 1, "outcomes": ["failed:backend_start_failed"] * jobs,
            "waits_for_start_timeout": True}


def can_start(scenario: dict) -> bool:
    return scenario["is_local"] and bool(scenario["start_command"]) and bool(scenario["working_folder"])


def answers_in_time(answers_after_s) -> bool:
    return answers_after_s is not None and answers_after_s < START_TIMEOUT_S
