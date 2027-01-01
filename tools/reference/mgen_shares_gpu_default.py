"""Default of "ComfyUI shares this computer's GPU" (MGEN-C-032): on for an address on this machine, else off.

Input: {"backend": "comfyui" | "forward", "address": configured ComfyUI address, "this_machine": [addresses]}.
Output: {"shares_gpu": bool}. The forwarding backend never shares the GPU.
"""
import ipaddress
from urllib.parse import urlsplit


def evaluate(setup: dict) -> dict:
    if setup["backend"] == "forward":
        return {"shares_gpu": False}
    host = urlsplit(setup["address"]).hostname or ""
    return {"shares_gpu": is_this_machine(host, setup.get("this_machine", []))}


def is_this_machine(host: str, own_addresses: list[str]) -> bool:
    if host == "localhost" or host in own_addresses:
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False
