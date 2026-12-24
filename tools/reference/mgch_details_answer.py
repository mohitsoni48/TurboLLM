"""What a done result's Details area shows for one answer of the part's Details read (MGCH-C-038, MGCH-C-094,
MGCH-C-104).

The answer is the shared shape the daemon route returns and the web client reads: {"job": the parent's job record,
"media": the part's media records}. Anything else is shown as the inline Details error, never thrown out of the card.

Input: {"answer": {"status": HTTP status, "body": the decoded body} or {"no_answer": true} when the read timed out or
the connection dropped}.
Output: {"shows": {"mode", "prompt", "negative_prompt", "size", "length_s", "durations_s", "seed", "steps",
"workflow", "ignored_fields"}} or {"error": the Details error string key}.
"""
from mgch_spec_tables import chat_string

JOB_FIELDS = {"id": str, "mode": str, "requested": dict, "resolved": dict, "workflow": dict, "ignored_fields": list}
VIDEO_MODES = {"text_to_video", "image_to_video"}
MODE_KEYS = {"image": "mgch.panel.mode_image", "video": "mgch.panel.mode_video"}


class MalformedAnswer(ValueError):
    """The Details answer does not hold the job record and the media records."""


def evaluate(read: dict) -> dict:
    answer = read["answer"]
    try:
        job, media = records_of(answer)
    except MalformedAnswer:
        return {"error": chat_string("mgch.result.details_failed")}
    return {"shows": shown_details(job, media)}


def records_of(answer: dict) -> tuple[dict, list[dict]]:
    if answer.get("no_answer") or answer.get("status") != 200:
        raise MalformedAnswer("the read failed")
    body = answer.get("body")
    if not isinstance(body, dict) or not isinstance(body.get("job"), dict) or not isinstance(body.get("media"), list):
        raise MalformedAnswer("no job record or media records")
    job = body["job"]
    for field, kind in JOB_FIELDS.items():
        if not isinstance(job.get(field), kind):
            raise MalformedAnswer(f"job record without {field}")
    if not all(isinstance(item, dict) and "id" in item and "type" in item for item in body["media"]):
        raise MalformedAnswer("a media record without id or type")
    return job, body["media"]


def shown_details(job: dict, media: list[dict]) -> dict:
    requested, resolved = job["requested"], job["resolved"]
    is_video = job["mode"] in VIDEO_MODES
    return {
        "mode": chat_string(MODE_KEYS["video" if is_video else "image"]),
        "prompt": requested.get("prompt"),
        "negative_prompt": requested.get("negative_prompt"),
        "size": {"width": resolved.get("width"), "height": resolved.get("height")},
        "length_s": resolved.get("length_s") if is_video else None,
        "durations_s": [item.get("duration_s") for item in media] if is_video else None,
        "seed": resolved.get("seed"),
        "steps": resolved.get("steps"),
        "workflow": {"name": job["workflow"].get("name"), "version": job["workflow"].get("version")},
        "ignored_fields": job["ignored_fields"],
    }
