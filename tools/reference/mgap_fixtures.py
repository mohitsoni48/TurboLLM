#!/usr/bin/env python3
"""Writes the media API fixtures, deterministically.

Usage:
    python3 -B tools/reference/mgap_fixtures.py          write the files and manifest.json
    python3 -B tools/reference/mgap_fixtures.py --check  fail if any written file differs from what this produces

Fixtures (specs/media-generation/api/validation/fixtures/):
  video-with-metadata.mp4  an MP4 (video/mp4 by its first bytes) with a "udta" box holding ComfyUI-style prompt and
                           workflow text, and a 16 KiB "mdat" payload of distinct bytes, so a byte range is
                           checkable position by position (MGAP-C-042.1, MGAP-C-042.2)
Images come from the parent's fixtures (specs/media-generation/validation/fixtures/), named by the checks.
"""
import argparse
import hashlib
import json
import struct
import sys
from pathlib import Path

from mgen_fixtures import MP4_HEAD, PROMPT_METADATA, WORKFLOW_METADATA

FIXTURES = Path(__file__).resolve().parents[2] / "specs" / "media-generation" / "api" / "validation" / "fixtures"
PAYLOAD_BYTES = 16384


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the media API fixtures")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    wanted = {"video-with-metadata.mp4": video_with_metadata()}
    wanted["manifest.json"] = manifest(wanted)
    if args.check:
        return report_drift(wanted)
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, content in wanted.items():
        (FIXTURES / name).write_bytes(content)
    print(f"wrote {len(wanted)} files to {FIXTURES}")
    return 0


def video_with_metadata() -> bytes:
    metadata = json.dumps({"prompt": PROMPT_METADATA, "workflow": WORKFLOW_METADATA}, sort_keys=True).encode()
    return MP4_HEAD + box(b"udta", box(b"cmnt", metadata)) + box(b"mdat", distinct_payload(PAYLOAD_BYTES))


def box(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", 8 + len(body)) + kind + body


def distinct_payload(size: int) -> bytes:
    """Bytes from a SHA-256 counter stream, so no two nearby positions of a range read alike by chance."""
    blocks = (hashlib.sha256(struct.pack(">I", counter)).digest() for counter in range(size // 32 + 1))
    return b"".join(blocks)[:size]


def manifest(files: dict[str, bytes]) -> bytes:
    body = {"generator": "tools/reference/mgap_fixtures.py",
            "sha256": {name: hashlib.sha256(content).hexdigest() for name, content in sorted(files.items())},
            "bytes": {name: len(content) for name, content in sorted(files.items())},
            "parent_fixtures_used": ["output-with-metadata.png", "output-second.png", "input-4x4.png",
                                     "output-text-named.png", "input-gif-named.png"]}
    return (json.dumps(body, indent=2) + "\n").encode()


def report_drift(wanted: dict[str, bytes]) -> int:
    drifted = [name for name, content in wanted.items()
               if not (FIXTURES / name).exists() or (FIXTURES / name).read_bytes() != content]
    for name in drifted:
        print(f"fixture drift: {FIXTURES / name}")
    return 1 if drifted else 0


if __name__ == "__main__":
    sys.exit(main())
