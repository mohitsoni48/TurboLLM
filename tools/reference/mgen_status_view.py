"""What the status chip and the status panel show (MGEN-C-080, MGEN-C-084, MGEN-C-112), from the one status shape.

Input: {"phase": "idle" | "running" | "reloading", "gpu_hold": "none" | "queue" | "gate_node" | "both" (only "none"
        or "gate_node" while idle, only "none" while reloading),
        "stage": the running job's stage string key or null, "percent": its percent or null, "queued": queued jobs,
        "model": the model being loaded again while reloading, else null}.
Output: {"chip": null | {"stage", "model", "percent", "queue_length", "name"},
         "panel": {"running_job", "model", "percent", "gpu_held"}}.
The chip shows while the phase is not idle or the GPU is held for media generation. During a gate-only hold (the gate
node holds while the phase is idle, also after the queue drained while the gate node still holds) the render is not
TurboLLM's, so chip and panel show ComfyUI rendering with no percent and no queue length. While reloading, chip and
panel show the reloading stage naming the model; the phase reads reloading only once no holder remains.
"""
from mgen_percent_display import shown_percent

COMFYUI_RENDERING = "mgen.status.comfyui_rendering"
RELOADING = "mgen.stage.reloading"


def evaluate(status: dict) -> dict:
    if is_gate_only(status):
        return {
            "chip": {"stage": COMFYUI_RENDERING, "model": None, "percent": None, "queue_length": None,
                     "name": "mgen.status.chip_label_comfyui"},
            "panel": {"running_job": COMFYUI_RENDERING, "model": None, "percent": None, "gpu_held": True},
        }
    if status["phase"] == "idle":
        return {"chip": None,
                "panel": {"running_job": "mgen.status.idle", "model": None, "percent": None, "gpu_held": False}}
    stage = RELOADING if status["phase"] == "reloading" else status["stage"]
    percent = None if status["percent"] is None else shown_percent(status["percent"])
    return {
        "chip": {"stage": stage, "model": status["model"], "percent": percent, "queue_length": status["queued"],
                 "name": "mgen.status.chip_label"},
        "panel": {"running_job": stage, "model": status["model"], "percent": percent,
                  "gpu_held": status["gpu_hold"] != "none"},
    }


def is_gate_only(status: dict) -> bool:
    return status["phase"] == "idle" and status["gpu_hold"] == "gate_node"
