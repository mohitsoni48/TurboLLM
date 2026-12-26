"""Reference for a request a page makes by itself, WebSocket included (CU-C-022.6, .10, .11)."""
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.append(str(Path(__file__).parent))
from navigation import is_local_target  # noqa: E402


def evaluate(request):
    public_page = not all(is_local_target(address, []) for address in request["page_addresses"])
    local_target = is_local_target(urlsplit(request["url"]).hostname, request["resolves_to"])
    # The task is not looked at: naming an address does not open it to a public page.
    return {"decision": "refuse" if public_page and local_target else "send"}
