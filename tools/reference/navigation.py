"""Reference for where the controlled browser may go (CU-C-021, CU-C-022)."""
import ipaddress
import re
from urllib.parse import urlsplit

DEFAULT_PORTS = {"http": 80, "https": 443}
ADDRESS_IN_TEXT = re.compile(r"(?:(https?)://)?(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::(\d+))?")


def _ip(host):
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        return None


def _is_loopback_name(host):
    ip = _ip(host)
    if ip is not None:
        return ip.is_loopback or ip.is_unspecified
    return host == "localhost" or host.endswith(".localhost")


def _is_local(host, machine_names):
    if _is_loopback_name(host) or host in machine_names:
        return True
    ip = _ip(host)
    return ip is not None and ip.is_private


def is_local_target(host, addresses, machine_names=()):
    """A target is local when written as one or when any address of its name is (CU-C-022)."""
    return _is_local(host, machine_names) or any(_is_local(a, machine_names) for a in addresses)


def _named_in(task, host, port):
    for scheme, named_host, named_port in ADDRESS_IN_TEXT.findall(task):
        default = DEFAULT_PORTS[scheme or "http"]
        # A sentence may end right after the address, so a trailing full stop is not part of the host.
        if named_host.strip("[]").rstrip(".").lower() == host and int(named_port or default) == port:
            return True
    return False


def evaluate(request):
    parts = urlsplit(request["url"])
    if parts.scheme not in DEFAULT_PORTS:
        return {"decision": "block"}
    host = parts.hostname
    port = parts.port or DEFAULT_PORTS[parts.scheme]
    own = request["own"]
    resolved = request.get("resolves_to", [])
    this_machine = any(_is_loopback_name(h) or h in own["machine_names"] for h in [host, *resolved])
    if host in own["published_hosts"] or (this_machine and port in [own["app_port"], *own["engine_ports"]]):
        return {"decision": "block"}
    if is_local_target(host, resolved, own["machine_names"]) and not _named_in(request["task"], host, port):
        return {"decision": "ask"}
    return {"decision": "allow"}
