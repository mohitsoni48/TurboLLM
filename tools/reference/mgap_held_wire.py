"""Wire behaviour of a /v1 text request while the chat model is swapped out (MGAP-C-080 to MGAP-C-082, MGAP-C-110).

Input: {"route": "chat_completions" | "messages" | "embeddings", "stream": bool,
        "gpu": "free" | "queue_running" | "queue_reloading" | "gate_node" | "queue_drained_gate_node",
        "target": "swapped_model" | "other_local_model" | "linked_machine", "may_load_models": bool,
        "then": "reloaded" | "reload_failed" | "client_disconnected"}.
Output: {"held", "opened_at_once", "opening_events", "keepalive", "max_keepalive_gap_s", "end"}.

The model is swapped out while the queue phase is running or reloading, or while the gate node holds the GPU
(alone, or after the queue drained with the phase reading idle). A request whose target is local is held, whatever
its credential may load; one routed to a linked machine is not. A held stream opens at once (Anthropic also sends
message_start) and gets the protocol's keep-alive. A request naming another local model waits until the GPU is
released (no queue hold and the gate node released), never merely for the queue phase to read idle, and is then
routed by today's rules after the swapped-out model's reload (MGAP-C-080.12 to MGAP-C-080.14).
"""
from mgap_error_map import evaluate as error_answer
from mgap_spec_tables import number

KEEPALIVE = {"chat_completions": "comment", "messages": "ping"}
OTHER_MODEL_ROUTED = "after_gpu_released_and_reload_as_today"
PROTOCOL = {"chat_completions": "openai", "messages": "anthropic", "embeddings": "openai"}


def evaluate(request: dict) -> dict:
    if request["gpu"] == "free" or request["target"] == "linked_machine":
        return {"held": False, "opened_at_once": False, "opening_events": [], "keepalive": None,
                "max_keepalive_gap_s": None, "end": {"kind": "as_today"}}
    is_stream = request["stream"]
    return {"held": True, "opened_at_once": is_stream,
            "opening_events": ["message_start"] if is_stream and request["route"] == "messages" else [],
            "keepalive": KEEPALIVE[request["route"]] if is_stream else None,
            "max_keepalive_gap_s": number("mgap.keepalive_s") if is_stream else None,
            "end": end_of(request)}


def end_of(request: dict) -> dict:
    outcome = request["then"]
    if outcome == "client_disconnected":
        return {"kind": "dropped", "queue_and_reload_affected": False}
    if outcome == "reloaded":
        routed = OTHER_MODEL_ROUTED if request["target"] == "other_local_model" else "after_model_loaded"
        return {"kind": "reply", "status": 200, "routed": routed, "done_marker": request["stream"]
                and request["route"] == "chat_completions"}
    failure = error_answer({"cause": "reload_failed", "protocol": PROTOCOL[request["route"]]})
    if not request["stream"]:
        return {"kind": "http_error", **failure}
    if request["route"] == "messages":
        return {"kind": "stream_error", "frame": "event: error", "envelope": "anthropic", "type": failure["type"],
                "message": failure["message"], "done_marker": False}
    return {"kind": "stream_error", "frame": "data: {error}", "envelope": "openai", "type": failure["type"],
            "code": failure["code"], "message": failure["message"], "done_marker": False}
