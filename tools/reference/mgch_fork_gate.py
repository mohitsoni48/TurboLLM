"""Whether Fork from here is allowed on a reply, and what the fork's copy of it does (MGCH-C-082, MGCH-C-111).

Fork is refused with the existing in-flight refusal only while the chat model is streaming text into the reply; a
forced reply whose job has not ended and a tool reply paused on its jobs hold no text being written and can be forked.
The fork's copy is never continued by the model.
Input: {"reply": {"origin": "forced" | "tool" | "text", "is_streaming_text": bool, "job_state": the job's state or
null}}.
Output: {"allowed": bool, "refusal": "generation_in_flight" or null, "model_continues_in_fork": false}.
"""


def evaluate(fork: dict) -> dict:
    if fork["reply"]["is_streaming_text"]:
        return {"allowed": False, "refusal": "generation_in_flight", "model_continues_in_fork": False}
    return {"allowed": True, "refusal": None, "model_continues_in_fork": False}
