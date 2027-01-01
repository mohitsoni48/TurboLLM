"""Queue phase of MGEN-C-021, MGEN-C-030, MGEN-C-033 and MGEN-C-105: held by the queue, never by a job.

Input: {"swaps": bool, "events": [...]} where "swaps" says whether a run swaps the chat model out (a model is
loaded and the backend shares the GPU), and events are
  "submit"         a job is accepted
  "end"            the oldest unfinished job ends (done, failed or cancelled)
  "gate_acquire"   the ComfyUI gate node takes its hold on the GPU
  "gate_release"   the gate node releases its hold
  "model_loaded"   the swapped-out model (or the load requested meanwhile) finished loading
  "reload_failed"  that load failed
Output: {"phases": phase after each event, "sent": the phase changes sent on the event stream, in order}.
The last job's end is recorded before the reload starts, so the phase moves running, reloading, idle. Reloading is
never entered while any holder remains: a queue that drains while the gate node holds goes idle (a gate-only hold),
and the gate node's later release starts the reload of the queue's swapped-out model, so the phase reads reloading.
"""


def evaluate(scenario: dict) -> dict:
    queue = QueuePhase(scenario["swaps"])
    phases = [queue.apply(event) for event in scenario["events"]]
    return {"phases": phases, "sent": queue.sent}


class QueuePhase:
    def __init__(self, swaps: bool):
        self.swaps = swaps
        self.unfinished = 0
        self.gate_node_holds = False
        self.awaits_gate_release = False
        self.phase = "idle"
        self.sent: list[str] = []

    def apply(self, event: str) -> str:
        if event == "submit":
            self.unfinished += 1
            self.awaits_gate_release = False
            self.enter("running")
        elif event == "end" and self.unfinished:
            self.unfinished -= 1
            if not self.unfinished:
                self.drain()
        elif event == "gate_acquire":
            self.gate_node_holds = True
        elif event == "gate_release":
            self.release_gate()
        elif event in ("model_loaded", "reload_failed") and self.phase == "reloading":
            self.enter("idle")
        return self.phase

    def drain(self) -> None:
        if self.swaps and self.gate_node_holds:
            self.awaits_gate_release = True
            self.enter("idle")
        else:
            self.enter("reloading" if self.swaps else "idle")

    def release_gate(self) -> None:
        self.gate_node_holds = False
        if self.awaits_gate_release and not self.unfinished:
            self.awaits_gate_release = False
            self.enter("reloading")

    def enter(self, phase: str) -> None:
        if phase != self.phase:
            self.phase = phase
            self.sent.append(phase)
