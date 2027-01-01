"""The one-time link token migration of MGEN-C-070 and MGEN-C-111: a link token whose grant lists exactly the
capabilities of the previous full preset gains media:generate; every other credential is left unchanged.

Input: {"previous_full_preset": [capabilities], "runs": how many times the migration runs (default 1),
        "keys": [{"id", "grant": null | {"kind": absent | "link" | "remote", "capabilities": [...]}}]}.
Output: {"capabilities": {key id: capabilities after the runs, sorted, or null for a key with no grant}}.
A grant with no kind is a link grant (grants made before remote-access grants existed). The preset name is not
stored on a token, so the capability set is how a full-preset token is recognised.
"""
CAPABILITY = "media:generate"


def evaluate(migration: dict) -> dict:
    previous_full = set(migration["previous_full_preset"])
    keys = migration["keys"]
    for _ in range(migration.get("runs", 1)):
        keys = [migrated(key, previous_full) for key in keys]
    return {"capabilities": {key["id"]: capabilities_of(key) for key in keys}}


def migrated(key: dict, previous_full: set[str]) -> dict:
    grant = key["grant"]
    if grant is None or grant.get("kind", "link") != "link" or set(grant["capabilities"]) != previous_full:
        return key
    return {**key, "grant": {**grant, "capabilities": [*grant["capabilities"], CAPABILITY]}}


def capabilities_of(key: dict) -> list[str] | None:
    return None if key["grant"] is None else sorted(set(key["grant"]["capabilities"]))
