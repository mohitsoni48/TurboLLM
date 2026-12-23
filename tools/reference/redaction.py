"""Reference for which saved fields must lose a typed sensitive value (CU-C-028.2, .4, .5).

The spec does not fix what replaces a removed value, so vectors name the fields that must no longer
contain it and the fields that must stay exactly as they were.
"""


def evaluate(run):
    typed = run["typed_into_sensitive_fields"]
    dirty = sorted(name for name, text in run["fields"].items() if any(value in text for value in typed))
    return {"must_remove_from": dirty, "unchanged": sorted(set(run["fields"]) - set(dirty))}
