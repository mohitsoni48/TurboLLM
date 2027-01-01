"""Expected warn lines and closes for repeated write failures (ERRS-C-106, ERRS-C-109), used to judge the bus,
invalidation stream and media relay drivers.

Input: {"failures": [{"owner": str, "kind": "subscriber" | "stream" | "relay",
                      "stream": "open" | "aborted" | "closed", "write": str}]} in the order they happened. A bus
subscriber has no stream of its own and is given as "open".
Output: {"warns": [{"owner": str, "write": str}] in order, "closed": sorted owners}.
A failure on a stream already aborted or closed is the page having gone: silent. Any other failure writes a warn line
the first time for its owner only. A relay closes after its first failure of either class and writes nothing more;
a subscriber and an invalidation stream keep going.
"""
GONE = {"aborted", "closed"}


def evaluate(case: dict) -> dict:
    warned, closed, warns = set(), set(), []
    for failure in case["failures"]:
        owner = failure["owner"]
        if owner in closed:
            continue
        if failure["stream"] not in GONE and owner not in warned:
            warned.add(owner)
            warns.append({"owner": owner, "write": failure["write"]})
        if failure["kind"] == "relay":
            closed.add(owner)
    return {"warns": warns, "closed": sorted(closed)}
