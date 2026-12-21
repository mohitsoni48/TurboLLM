"""The counted GPU hold of MGEN-C-030 to MGEN-C-035 and MGEN-C-104, shared by the queue and the ComfyUI gate node.

Input: {"loaded": null | {"model", "options"}, "shares_gpu": bool, "ops": [...]} with ops
  {"op": "acquire", "holder": "queue" | "gate_node", "unloading": bool}
      a holder asks for the GPU; with "unloading" true the unload it starts has not finished yet
  {"op": "unload_done"}                       the unload in progress finishes
  {"op": "release", "holder": "queue" | "gate_node"}
  {"op": "model_start", "path": "load" | "restart_same_engine" | "restart_other_engine" | "startup_auto_load",
   "model", "options", "fails": bool}         any model start path (MGEN-C-035)
  {"op": "user_load", "model", "options"}     a load the user starts, the "load" path that succeeds
  {"op": "read_hold"}                         observe who holds the GPU now
Output: {"effects": ["unload <model>", "reload <model> <options>", "load <model> <options>",
                     "failed_load <model>", "hold <holders joined by + | none>"], "loaded": final}.
The queue holds only when a chat model is loaded and the backend shares the GPU; the first holder unloads, the last
release loads the unloaded model with its options, or the start requested meanwhile instead. A start while any holder
remains, or while an unload is in progress, puts nothing on the GPU and is recorded as the start requested meanwhile.
A release that arrives while an unload is in progress is applied once the unload finishes, so no hold is left stuck.
Every failed start, at once or after being held, reads failed_load and never loaded.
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
        self.is_unloading = False
        self.releases_after_unload: list[str] = []
        self.suspended: dict | None = None
        self.requested: dict | None = None
        self.effects: list[str] = []

    def apply(self, op: dict) -> None:
        kind = op["op"]
        if kind == "acquire":
            if self.acquire(op["holder"]) and op.get("unloading", False):
                self.is_unloading = True
        elif kind == "unload_done":
            self.finish_unload()
        elif kind == "release":
            self.release(op["holder"])
        elif kind == "read_hold":
            self.effects.append(f"hold {'+'.join(sorted(self.holders)) or 'none'}")
        else:
            self.start_model(start_request(op))

    def acquire(self, holder: str) -> bool:
        """Counts the holder; True when this acquire started the unload."""
        if holder == "queue" and not self.holders and (self.loaded is None or not self.shares_gpu):
            return False
        starts_unload = not self.holders and self.loaded is not None
        if starts_unload:
            self.suspended = self.loaded
            self.effects.append(f"unload {self.loaded['model']}")
            self.loaded = None
        self.holders.add(holder)
        return starts_unload

    def finish_unload(self) -> None:
        self.is_unloading = False
        for holder in self.releases_after_unload:
            self.release(holder)
        self.releases_after_unload = []

    def release(self, holder: str) -> None:
        if self.is_unloading:
            self.releases_after_unload.append(holder)
            return
        if holder not in self.holders:
            return
        self.holders.discard(holder)
        if self.holders:
            return
        if self.requested is not None:
            self.put_on_gpu("load", self.requested)
        elif self.suspended is not None:
            self.put_on_gpu("reload", self.suspended)
        self.suspended = self.requested = None

    def start_model(self, wanted: dict) -> None:
        if self.holders or self.is_unloading:
            self.requested = wanted
        else:
            self.put_on_gpu("load", wanted)

    def put_on_gpu(self, verb: str, model: dict) -> None:
        if model.get("fails", False):
            self.effects.append(f"failed_load {model['model']}")
            self.loaded = None
            return
        self.effects.append(f"{verb} {model['model']} {model['options']}")
        self.loaded = {"model": model["model"], "options": model["options"]}


def start_request(op: dict) -> dict:
    return {"model": op["model"], "options": op["options"], "fails": op.get("fails", False)}
