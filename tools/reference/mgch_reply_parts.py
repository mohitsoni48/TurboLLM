"""The ordered parts of one assistant reply as a turn produces them (MGCH-C-004, MGCH-C-021, MGCH-C-103).

Input: {"events": in order, each {"text": chunk} from the model, {"call": tool name, "job_id"} for an allowed generate
call, or {"done": job ID, "media": [{"id", "type"}]} when that job ends done}.
Output: {"parts": [{"type": "text", "text"} | {"type": "generation", "job_id"} while the job runs |
{"type": "image" | "video", "job_id", "media_id"} once done]}. Adjacent text chunks join into one part; a job's media
take its generation part's place, in call order.
"""


def evaluate(turn: dict) -> dict:
    parts: list[dict] = []
    for event in turn["events"]:
        if "text" in event:
            append_text(parts, event["text"])
        elif "call" in event:
            parts.append({"type": "generation", "job_id": event["job_id"]})
        else:
            replace_with_media(parts, event["done"], event["media"])
    return {"parts": parts}


def append_text(parts: list[dict], chunk: str) -> None:
    if parts and parts[-1]["type"] == "text":
        parts[-1]["text"] += chunk
    else:
        parts.append({"type": "text", "text": chunk})


def replace_with_media(parts: list[dict], job_id: str, media: list[dict]) -> None:
    index = next(i for i, part in enumerate(parts) if part["type"] == "generation" and part["job_id"] == job_id)
    parts[index:index + 1] = [{"type": item["type"], "job_id": job_id, "media_id": item["id"]} for item in media]
