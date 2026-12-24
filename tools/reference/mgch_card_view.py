"""What a progress card shows for one job snapshot (MGCH-C-030, MGCH-C-033, MGCH-C-034, MGCH-C-035, MGCH-C-039,
MGCH-C-104).

Input: {"kind": "image" | "video", "job": the parent's status read for the job (state, and ahead, step, total, model,
machine, reason as the state needs), "link_down": bool for a forwarded job whose link is down, "queue_phase": the
parent's queue phase, "part": "owning" (absent) or "reference" for a fork's or an edit's copy, which follows its job
read-only with no Cancel and no Retry (MGCH-C-082, MGCH-C-111)}.
Output: {"title": string key (the generating title while the job has not ended, the done title by kind once done,
the state text's key once failed, cancelled or interrupted), "text": {"key", "args"} or null when the result is
shown, "shows_result": bool, "cancel": bool, "retry": bool}. The queue phase never changes a card: a job's end is final.
"""
from mgch_spec_tables import chat_string, parent_string

ENDED = {"done", "failed", "cancelled", "interrupted"}
RETRYABLE = {"failed", "cancelled", "interrupted"}
GENERATING_TITLES = {"image": "mgch.card.title_image", "video": "mgch.card.title_video"}
DONE_TITLES = {"image": "mgch.card.title_image_done", "video": "mgch.card.title_video_done"}


def evaluate(card: dict) -> dict:
    job = card["job"]
    state = job["state"]
    is_owning = card.get("part", "owning") == "owning"
    shown_text = stage_text(job, card.get("link_down", False))
    return {
        "title": title(card["kind"], state, shown_text),
        "text": shown_text,
        "shows_result": state == "done",
        "cancel": is_owning and state not in ENDED,
        "retry": is_owning and state in RETRYABLE,
    }


def title(kind: str, state: str, shown_text: dict | None) -> str:
    if state == "done":
        return chat_string(DONE_TITLES[kind])
    if state in ENDED:
        return shown_text["key"]
    return chat_string(GENERATING_TITLES[kind])


def stage_text(job: dict, is_link_down: bool) -> dict | None:
    state = job["state"]
    if state == "done":
        return None
    if is_link_down and state not in ENDED:
        return text("mgen.stage.reconnecting", machine=job["machine"])
    texts = {
        "queued": lambda: text("mgen.stage.queued", ahead=job["ahead"]),
        "starting": lambda: text("mgen.stage.starting_backend"),
        "freeing_gpu": lambda: text("mgen.stage.freeing_gpu", model=job["model"]),
        "rendering": lambda: text("mgen.stage.rendering", step=job["step"], total=job["total"]),
        "saving": lambda: text("mgen.stage.saving"),
        "failed": lambda: text("mgen.state.failed", reason=job["reason"]),
        "cancelled": lambda: text("mgen.state.cancelled"),
        "interrupted": lambda: text("mgen.state.interrupted"),
    }
    return texts[state]()


def text(key: str, **args) -> dict:
    return {"key": parent_string(key), "args": args}
