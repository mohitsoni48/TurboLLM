"""The one per-file media limit of MGEN-C-051, MGEN-C-055 and MGEN-C-113, shared by backend outputs and registered
files: value:mgen.media.max_bytes (value:mgen.output.max_bytes and value:mgen.register.max_bytes are names for it).

Input: {"purpose": "output" | "register", "bytes": file size}.
Output: {"accepted": bool, "failure": null, "output_too_large" for an output, or "refused" for a registration}.
"""
from mgen_spec_tables import number

LIMIT_NAME = {"output": "mgen.output.max_bytes", "register": "mgen.register.max_bytes"}
FAILURE = {"output": "output_too_large", "register": "refused"}


def evaluate(file: dict) -> dict:
    is_within = file["bytes"] <= number(LIMIT_NAME[file["purpose"]])
    return {"accepted": is_within, "failure": None if is_within else FAILURE[file["purpose"]]}
