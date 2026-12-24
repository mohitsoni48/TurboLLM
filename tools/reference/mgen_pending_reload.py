"""The pending reload of MGEN-C-036 and MGEN-C-116: the model unloaded for a render is running again, or reported.

Input: {"running": {"model", "options"}, "ops": [...]} with ops
  {"op": "acquire", "holder": "queue" | "gate_node"}   a holder takes the GPU; the first one unloads the running model
  {"op": "release", "holder": "queue" | "gate_node"}   the release that leaves no holder starts the reload attempt
  {"op": "outcome", "result": "loaded" | "refused" | "failed", "reason": text (failed only)}
                                                       how the attempt in progress ended
  {"op": "user_load", "model", "options"}              a load the user asks for while a holder remains
  {"op": "load_again"}                                 the reload-failed notice's load again
  {"op": "dismiss"}                                    the reload-failed notice's dismiss
Output: {"shown": the engine state the app shell shows after each op, "log": the daemon's reload log lines,
         "notice": the reload-failed notice at the end or null, "running": the model running at the end or null}.
A refused attempt keeps the pending reload and is started again by the release that next leaves no holder, or at
once when no holder remains by the time the refusal settles, so a refusal never leaves the engine stopped. A failed
attempt is logged with the model and reason and shown as the notice; a newer failure replaces the notice. While a
reload is pending the shown state is reload pending, or starting while the attempt loads, never stopped.
"""
from mgen_spec_tables import declared_string

RELOAD_PENDING = declared_string("mgen.engine.reload_pending")
RELOAD_FAILED = declared_string("mgen.error.reload_failed")
RUNNING, STARTING, FAILED_LOAD = "running", "starting", "error"


def evaluate(scenario: dict) -> dict:
    reload = PendingReload(scenario["running"])
    shown = []
    for op in scenario["ops"]:
        reload.apply(op)
        shown.append(reload.shown_state())
    return {"shown": shown, "log": reload.log, "notice": reload.notice, "running": reload.running}


class PendingReload:
    def __init__(self, running: dict):
        self.running: dict | None = running
        self.holders: set[str] = set()
        self.pending: dict | None = None
        self.is_attempting = False
        self.has_failed_load = False
        self.notice: dict | None = None
        self.log: list[str] = []

    def apply(self, op: dict) -> None:
        handlers = {"acquire": self.acquire, "release": self.release, "outcome": self.settle,
                    "user_load": self.replace_with_user_load, "load_again": self.load_again, "dismiss": self.dismiss}
        if op["op"] not in handlers:
            raise ValueError(f"unknown op {op['op']!r}")
        handlers[op["op"]](op)

    def shown_state(self) -> str:
        if self.pending:
            return STARTING if self.is_attempting else RELOAD_PENDING
        if self.running:
            return RUNNING
        return FAILED_LOAD if self.has_failed_load else "stopped"

    def acquire(self, op: dict) -> None:
        self.holders.add(op["holder"])
        if self.running:
            self.unload_for_render()

    def release(self, op: dict) -> None:
        if op["holder"] not in self.holders:
            raise ValueError(f"{op['holder']} releases a hold it does not have")
        self.holders.discard(op["holder"])
        if not self.holders and self.pending and not self.is_attempting:
            self.attempt()

    def settle(self, op: dict) -> None:
        if not self.is_attempting:
            raise ValueError("an outcome arrives with no reload attempt in progress")
        self.is_attempting = False
        settlers = {"loaded": self.settle_loaded, "refused": self.settle_refused, "failed": self.settle_failed}
        settlers[op["result"]](op)

    def replace_with_user_load(self, op: dict) -> None:
        if not self.holders:
            raise ValueError("a user load while no holder remains is an ordinary load, not part of a pending reload")
        self.pending = {"model": op["model"], "options": op["options"]}

    def load_again(self, op: dict) -> None:
        if not self.notice:
            raise ValueError("load again needs the reload-failed notice")
        self.pending = {"model": self.notice["model"], "options": self.notice["options"]}
        self.has_failed_load = False
        if not self.holders:
            self.is_attempting = True

    def dismiss(self, op: dict) -> None:
        self.notice = None

    def unload_for_render(self) -> None:
        self.pending = self.running
        self.running = None

    def attempt(self) -> None:
        self.is_attempting = True
        self.log.append(f"reloading {self.pending['model']}")

    def settle_loaded(self, op: dict) -> None:
        self.log.append(f"reloaded {self.pending['model']}")
        self.running, self.pending, self.notice = self.pending, None, None
        if self.holders:
            self.unload_for_render()

    def settle_refused(self, op: dict) -> None:
        self.log.append(f"reload of {self.pending['model']} refused: GPU held")
        if not self.holders:
            self.attempt()

    def settle_failed(self, op: dict) -> None:
        model = self.pending
        self.log.append(f"reload of {model['model']} failed: {op['reason']}")
        self.notice = {"text": RELOAD_FAILED, "model": model["model"], "options": model["options"],
                       "reason": op["reason"]}
        self.pending = None
        self.has_failed_load = True
