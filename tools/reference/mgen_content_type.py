"""Content typing of MGEN-C-108 and MGEN-C-113: a file's type comes from its first bytes, never its name or label.

Input: {"head_hex": first bytes in hex, "purpose": "input" | "output" | "register", "declared": any label}.
Output: {"type": sniffed type or "unknown", "accepted": bool}. Inputs accept value:mgen.input.types only;
backend outputs and registered files accept any sniffed image or video type.
"""
from mgen_spec_tables import word_list

SIGNATURES = (
    ("image/png", 0, bytes.fromhex("89504e470d0a1a0a")),
    ("image/jpeg", 0, bytes.fromhex("ffd8ff")),
    ("image/gif", 0, b"GIF8"),
    ("video/webm", 0, bytes.fromhex("1a45dfa3")),
    ("video/mp4", 4, b"ftyp"),
)
INPUT_TYPE_NAMES = {"PNG": "image/png", "JPEG": "image/jpeg", "WebP": "image/webp"}


def evaluate(file: dict) -> dict:
    sniffed = sniff(bytes.fromhex(file["head_hex"]))
    return {"type": sniffed, "accepted": is_accepted(sniffed, file["purpose"])}


def sniff(head: bytes) -> str:
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    for content_type, offset, signature in SIGNATURES:
        if head[offset:offset + len(signature)] == signature:
            return content_type
    return "unknown"


def is_accepted(content_type: str, purpose: str) -> bool:
    if purpose == "input":
        return content_type in {INPUT_TYPE_NAMES[name] for name in word_list("mgen.input.types")}
    return content_type.startswith(("image/", "video/"))
