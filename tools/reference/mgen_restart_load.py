"""Which model loads at daemon start (MGEN-C-060, MGEN-C-109): a durable swap record wins over the existing
"Load the last model at startup" setting, and only one load happens.

Input: {"swap_record": null | {"model", "options"}, "load_last_on_start": bool, "last_model": null | {"model", "options"}}.
Output: {"loads": ["<model> <options>", ...] in order}.
"""


def evaluate(start: dict) -> dict:
    record = start["swap_record"]
    if record is not None:
        return {"loads": [described(record)]}
    if start["load_last_on_start"] and start["last_model"] is not None:
        return {"loads": [described(start["last_model"])]}
    return {"loads": []}


def described(model: dict) -> str:
    return f"{model['model']} {model['options']}"
