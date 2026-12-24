"""What a reply stores and shows for generate calls that never ran (MGCH-C-090, MGCH-C-091, MGCH-C-113).

Input: {"events": in order, each {"text": chunk} from the model or {"call": "generate_image" | "generate_video",
"id", "prompt", "answer": "expired" | "declined" | "pending"} for a generate call and how its approval ended
("pending" when it was still awaiting approval), "end": null when the turn went on to its normal end, or "stop",
"error" or "restart" for what ended the turn}.
Output: {"stored": {"parts": the stored assistant message's parts in order}, "model_results": {call ID: the existing
result the model receives}, "jobs_submitted": the number of jobs created}. A call part carries its tool, prompt,
not-run status, row text key and whether it shows a done mark. The message is never stored empty.
"""
from mgch_spec_tables import chat_string

NOT_RUN_TEXTS = {
    "expired": "mgch.tool.not_run_expired",
    "declined": "mgch.tool.not_run_declined",
    "stopped": "mgch.tool.not_run_stopped",
}
MODEL_RESULTS = {"expired": "no_answer", "declined": "denied"}
TURN_ENDS = {"stop", "error", "restart"}


def evaluate(turn: dict) -> dict:
    end = turn["end"]
    if end is not None and end not in TURN_ENDS:
        raise ValueError(f"unknown turn end: {end}")
    parts: list[dict] = []
    model_results: dict[str, str] = {}
    for event in turn["events"]:
        if "text" in event:
            append_text(parts, event["text"])
            continue
        status = not_run_status(event["answer"], end)
        parts.append(call_part(event, status))
        if status in MODEL_RESULTS:
            model_results[event["id"]] = MODEL_RESULTS[status]
    if not parts:
        raise ValueError("a turn with no text and no calls stores nothing to test")
    return {"stored": {"parts": parts}, "model_results": model_results, "jobs_submitted": 0}


def not_run_status(answer: str, end: str | None) -> str:
    if answer == "pending":
        if end is None:
            raise ValueError("a call still awaiting approval needs a turn end")
        return "stopped"
    if answer not in MODEL_RESULTS:
        raise ValueError(f"unknown approval answer: {answer}")
    return answer


def call_part(call: dict, status: str) -> dict:
    return {
        "type": "tool_call",
        "tool": call["call"],
        "prompt": call["prompt"],
        "status": status,
        "row_text": chat_string(NOT_RUN_TEXTS[status]),
        "done_mark": False,
    }


def append_text(parts: list[dict], chunk: str) -> None:
    if parts and parts[-1]["type"] == "text":
        parts[-1]["text"] += chunk
    else:
        parts.append({"type": "text", "text": chunk})
