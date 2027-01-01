"""What the gallery header's storage figure shows (MGGL-C-009, MGGL-C-050, MGGL-C-101, MGGL-C-108): the parent
storage summary read under the same credential, unchanged by filters, never a figure of the gallery's own.

Input: {"device": "media_host" | "forwarding", "machine": media host name on a forwarding device,
        "summary": {"count", "bytes"} or {"host_unreachable": true} (the parent summary's total for the caller),
        "filter": the current filter, which must not matter}.
Output: {"string": key shown, "count", "bytes", "machine"} with the fields the key fills; sizes are formatted by the
locale's rules from "bytes".
"""


def evaluate(request: dict) -> dict:
    summary = request["summary"]
    if summary.get("host_unreachable"):
        return {"string": "mgen.media.host_unreachable", "machine": request["machine"]}
    if request["device"] == "forwarding":
        return {"string": "mggl.storage_remote", "count": summary["count"], "bytes": summary["bytes"],
                "machine": request["machine"]}
    return {"string": "mggl.storage", "count": summary["count"], "bytes": summary["bytes"]}
