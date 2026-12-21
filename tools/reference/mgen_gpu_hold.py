"""The counted GPU hold of MGEN-C-030 to MGEN-C-034 and MGEN-C-104, shared by the queue and the ComfyUI gate node.

Input: {"loaded": null | {"model", "options"}, "shares_gpu": bool, "ops": [...]} with ops
  {"op": "acquire", "holder": "queue" | "gate_node"}
  {"op": "release", "holder": "queue" | "gate_node"}
  {"op": "user_load", "model", "options"}     a load the user starts while the GPU is held
Output: {"effects": ["unload <model>", "reload <model> <options>", "load <model> <options>"], "loaded": final}.
The queue holds only when a chat model is loaded and the backend shares the GPU; the first holder unloads,
the last release loads the unloaded model with its options, or the load requested meanwhile instead.
"""


def evaluate(scenario: dict) -> dict:
    gate = GpuHold(scenario["loaded"], scenario["shares_gpu"])
    for op in scenario["ops"]:
        gate.apply(op)
    return {"effects": gate.effects, "loaded": gate.loaded}


class GpuHold:
    def __init__(self, loaded: dict | None, shares_gpu: bool):
        self.loaded = loaded
        self.shares_gpu = shares_gpu
        self.holders: set[str] = set()
        self.suspended: dict | None = None
        self.requested: dict | None = None
        self.effects: list[str] = []

    def apply(self, op: dict) -> None:
        if op["op"] == "acquire":
            self.acquire(op["holder"])
        elif op["op"] == "release":
            self.release(op["holder"])
        else:
            self.user_load({"model": op["model"], "options": op["options"]})

    def acquire(self, holder: str) -> None:
        if holder == "queue" and not self.holders and (self.loaded is None or not self.shares_gpu):
            return
        if not self.holders and self.loaded is not None:
            self.suspended = self.loaded
            self.effects.append(f"unload {self.loaded['model']}")
            self.loaded = None
        self.holders.add(holder)

    def release(self, holder: str) -> None:
        if holder not in self.holders:
            return
        self.holders.discard(holder)
        if self.holders:
            return
        if self.requested is not None:
            self.load("load", self.requested)
        elif self.suspended is not None:
            self.load("reload", self.suspended)
        self.suspended = self.requested = None

    def user_load(self, wanted: dict) -> None:
        if self.holders:
            self.requested = wanted
        else:
            self.load("load", wanted)

    def load(self, verb: str, model: dict) -> None:
        self.effects.append(f"{verb} {model['model']} {model['options']}")
        self.loaded = model
