"""Where a default's model file is downloaded to, or that it must be placed by hand (MGWF-C-028, MGWF-C-107).

Input: {"comfy_address": the ComfyUI address in Settings > ComfyUI, "gate_custom_nodes": the custom nodes folder the
        gate node was installed into or null, "install_location": the location in Settings > ComfyUI or null,
        "file": {"name", "folder_kind"}}.
Output: {"route": "download", "destination": "<install>/models/<folder kind>/<name>"} or
        {"route": "manual", "reason": string key}.
Only a loopback address is on this machine here; how another address of this machine is treated is not judged.
"""
from pathlib import PurePosixPath
from urllib.parse import urlsplit

LOOPBACK = ("127.0.0.1", "localhost", "::1")


def evaluate(case: dict) -> dict:
    install = install_folder(case)
    if urlsplit(case["comfy_address"]).hostname not in LOOPBACK or install is None:
        return {"route": "manual", "reason": "mgwf.manual.reason_remote"}
    file = case["file"]
    return {"route": "download", "destination": str(install / "models" / file["folder_kind"] / file["name"])}


def install_folder(case: dict) -> PurePosixPath | None:
    if case["gate_custom_nodes"]:
        return PurePosixPath(case["gate_custom_nodes"]).parent
    if case["install_location"]:
        return PurePosixPath(case["install_location"])
    return None
