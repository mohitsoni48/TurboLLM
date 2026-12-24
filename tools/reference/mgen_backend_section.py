"""The backend section of Settings > Media generation (MGEN-C-009, MGEN-W-001, MGEN-A-001, MGEN-C-110).

Input: {"offered": backends the platform offers, each "comfyui" or "forward", "selected": the selected backend,
        "modes": the modes the selected backend reports, in the order it reports them}.
Output: {"backend_row": {"title": string key, "backend": the named backend's string key or null,
                         "choice": null | {"label": string key, "options": [{"backend", "selected"}]},
                         "description": {"label": string key, "modes": mode string keys}},
         "shares_gpu_row": {"title", "description", "control"}}.
One offered backend is a read-only row titled with the backend line naming it and no choice; more than one is a
choice labelled Backend with the selected one marked. The modes are the backend row's description, under a visible
label, each by its mode name.
"""
from mgen_spec_tables import declared_string

BACKEND_NAMES = {"comfyui": "mgen.settings.backend_comfyui", "forward": "mgen.settings.backend_forward"}
MODE_NAMES = ("text_to_image", "text_to_video", "image_to_image", "image_to_video")


def evaluate(section: dict) -> dict:
    offered, selected = section["offered"], section["selected"]
    if selected not in offered:
        raise ValueError(f"selected backend {selected!r} is not offered")
    return {"backend_row": backend_row(offered, selected, section["modes"]), "shares_gpu_row": shares_gpu_row()}


def backend_row(offered: list[str], selected: str, modes: list[str]) -> dict:
    description = {"label": declared_string("mgen.settings.modes_line"), "modes": [mode_name(m) for m in modes]}
    if len(offered) == 1:
        return {"title": declared_string("mgen.settings.backend_line"), "backend": backend_name(selected),
                "choice": None, "description": description}
    options = [{"backend": backend_name(b), "selected": b == selected} for b in offered]
    return {"title": declared_string("mgen.settings.backend"), "backend": None,
            "choice": {"label": declared_string("mgen.settings.backend"), "options": options},
            "description": description}


def shares_gpu_row() -> dict:
    return {"title": declared_string("mgen.settings.shares_gpu"),
            "description": declared_string("mgen.settings.shares_gpu_hint"), "control": "checkbox"}


def backend_name(backend: str) -> str:
    return declared_string(BACKEND_NAMES[backend])


def mode_name(mode: str) -> str:
    if mode not in MODE_NAMES:
        raise ValueError(f"unknown mode {mode!r}")
    return declared_string(f"mgen.mode.{mode}")
