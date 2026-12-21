"""The model wait state of MGEN-C-031 and MGEN-C-104: whether a request that needs a chat model is held, and what
its client reads while it is held.

Input: {"phase": "idle" | "running" | "reloading", "gate_node_holds": bool, "queued": jobs left, "model": the
swapped-out model's name}.
Output: {"held": bool, "reads": string key or null, "count": jobs left or null, "model": model name or null}.
A request is held while the queue phase is not idle or the gate node holds the GPU. The queue phase decides what it
reads; only a gate-only hold (the gate node holds while the phase is idle) reads ComfyUI rendering. A queue that drains
while the gate node still holds leaves the phase idle, so that is a gate-only hold; the phase reads reloading only once
no holder remains (MGEN-C-105), so reloading never comes with the gate node holding.
"""


def evaluate(state: dict) -> dict:
    if state["phase"] == "running":
        return wait_state("mgen.chat.waiting_for_media", count=state["queued"])
    if state["phase"] == "reloading":
        return wait_state("mgen.stage.reloading", model=state["model"])
    if state["gate_node_holds"]:
        return wait_state("mgen.status.comfyui_rendering")
    return {"held": False, "reads": None, "count": None, "model": None}


def wait_state(reads: str, count: int | None = None, model: str | None = None) -> dict:
    return {"held": True, "reads": reads, "count": count, "model": model}
