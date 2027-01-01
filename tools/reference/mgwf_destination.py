"""Where a default's model file is downloaded to, or that it must be placed by hand (MGWF-C-028, MGWF-C-107).

Input: {"comfy_address": the ComfyUI address in Settings > ComfyUI, "host_name": this computer's host name,
        "own_addresses": addresses assigned to this computer's network interfaces, "gate_custom_nodes": the custom
        nodes folder the gate node was installed into or null, "install_location": the location in Settings > ComfyUI
        or null, "file": {"name", "folder_kind"}}.
Output: {"route": "download", "destination": "<install>/models/<folder kind>/<name>"} or
        {"route": "manual", "reason": string key}.
An address is on this computer when it is a loopback address, this computer's host name or one of its own addresses,
its LAN address included.
"""
from ipaddress import ip_address
from pathlib import PurePosixPath
from urllib.parse import urlsplit


def evaluate(case: dict) -> dict:
    install = install_folder(case)
    if install is None or not is_on_this_computer(case["comfy_address"], case["host_name"], case["own_addresses"]):
        return {"route": "manual", "reason": "mgwf.manual.reason_remote"}
    file = case["file"]
    return {"route": "download", "destination": str(install / "models" / file["folder_kind"] / file["name"])}


def is_on_this_computer(address: str, host_name: str, own_addresses: list[str]) -> bool:
    host = urlsplit(address).hostname
    if host in ("localhost", host_name.lower()):
        return True
    try:
        parsed = ip_address(host)
    except ValueError:
        return False
    return parsed.is_loopback or parsed in {ip_address(own) for own in own_addresses}


def install_folder(case: dict) -> PurePosixPath | None:
    if case["gate_custom_nodes"]:
        return PurePosixPath(case["gate_custom_nodes"]).parent
    if case["install_location"]:
        return PurePosixPath(case["install_location"])
    return None
