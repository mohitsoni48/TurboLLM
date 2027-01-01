#!/usr/bin/env python3
"""Writes the media generation fixtures the validation flows feed to the ComfyUI protocol stub, deterministically.

Usage:
    python3 -B tools/reference/mgen_fixtures.py              write the files and manifest.json
    python3 -B tools/reference/mgen_fixtures.py --check      fail if any written file differs from what this produces
    python3 -B tools/reference/mgen_fixtures.py --large DIR  write the size-limit files into DIR (never committed)

Fixtures (specs/media-generation/validation/fixtures/):
  output-with-metadata.png  8x8 PNG with ComfyUI-style "prompt" and "workflow" text chunks (MGEN-C-050.1)
  output-second.png         a second distinct PNG, for a workflow writing two images (MGEN-C-050.2)
  input-4x4.png             a small valid input image (MGEN-C-082.1, MGEN-C-055.1)
  output-text-named.png     JSON text under a .png name (MGEN-C-051.1)
  input-gif-named.png       a GIF under a .png name (MGEN-C-011.2)

Size-limit files, generated at test time by --large and never committed (manifest.json lists their size and head):
  media-at-limit.mp4        an MP4 header padded with zero bytes to exactly value:mgen.media.max_bytes (MGEN-C-055.3)
  media-over-limit.mp4      the same, one byte longer (MGEN-C-051.2, MGEN-C-055.2)
The padding is written as a sparse file where the file system allows it, so 2 GiB costs almost no disk.
"""
import argparse
import hashlib
import json
import struct
import sys
import zlib
from pathlib import Path

from mgen_spec_tables import number

FIXTURES = Path(__file__).resolve().parents[2] / "specs" / "media-generation" / "validation" / "fixtures"
PROMPT_METADATA = json.dumps({"3": {"class_type": "KSampler", "inputs": {"seed": 42, "steps": 20}},
                              "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "a red fox in snow"}}},
                             sort_keys=True)
WORKFLOW_METADATA = json.dumps({"last_node_id": 9, "nodes": [{"id": 3, "type": "KSampler"}]}, sort_keys=True)
MP4_HEAD = bytes.fromhex("000000186674797069736f6d0000020069736f6d6d703431")  # ftyp box: isom, mp41


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the media generation fixtures")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--large", metavar="DIR", type=Path, help="write the size-limit files into DIR")
    args = parser.parse_args(argv)
    if args.large:
        return write_large_files(args.large)
    wanted = fixture_files()
    wanted["manifest.json"] = manifest(wanted)
    if args.check:
        return report_drift(wanted)
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, content in wanted.items():
        (FIXTURES / name).write_bytes(content)
    print(f"wrote {len(wanted)} files to {FIXTURES}")
    return 0


def fixture_files() -> dict[str, bytes]:
    return {
        "output-with-metadata.png": png(8, 8, (200, 60, 20), {"prompt": PROMPT_METADATA, "workflow": WORKFLOW_METADATA}),
        "output-second.png": png(8, 8, (20, 60, 200), {"prompt": PROMPT_METADATA}),
        "input-4x4.png": png(4, 4, (90, 90, 90), {}),
        "output-text-named.png": b'{"error": "this is not an image"}\n',
        "input-gif-named.png": bytes.fromhex("47494638396101000100800000000000ffffff2c00000000010001000002024401003b"),
    }


def large_file_sizes() -> dict[str, int]:
    limit = number("mgen.media.max_bytes")
    return {"media-at-limit.mp4": limit, "media-over-limit.mp4": limit + 1}


def write_large_files(directory: Path) -> int:
    directory.mkdir(parents=True, exist_ok=True)
    for name, size in large_file_sizes().items():
        with open(directory / name, "wb") as file:
            file.write(MP4_HEAD)
            file.truncate(size)
    print(f"wrote {len(large_file_sizes())} size-limit files to {directory}")
    return 0


def manifest(files: dict[str, bytes]) -> bytes:
    entries = {name: hashlib.sha256(content).hexdigest() for name, content in sorted(files.items())}
    generated = {name: {"bytes": size, "head_hex": MP4_HEAD.hex(), "padding": "zero bytes"}
                 for name, size in large_file_sizes().items()}
    body = {"generator": "tools/reference/mgen_fixtures.py", "sha256": entries,
            "generated_at_test_time": {"command": "python3 -B tools/reference/mgen_fixtures.py --large <dir>",
                                       "files": generated}}
    return (json.dumps(body, indent=2) + "\n").encode()


def report_drift(wanted: dict[str, bytes]) -> int:
    drifted = [name for name, content in wanted.items()
               if not (FIXTURES / name).exists() or (FIXTURES / name).read_bytes() != content]
    for name in drifted:
        print(f"fixture drift: {FIXTURES / name}")
    return 1 if drifted else 0


def png(width: int, height: int, colour: tuple[int, int, int], text_chunks: dict[str, str]) -> bytes:
    rows = b"".join(b"\x00" + bytes(colour) * width for _ in range(height))
    chunks = [chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))]
    chunks += [chunk(b"tEXt", key.encode("latin-1") + b"\x00" + value.encode("latin-1"))
               for key, value in text_chunks.items()]
    chunks += [chunk(b"IDAT", zlib.compress(rows, 9)), chunk(b"IEND", b"")]
    return b"\x89PNG\r\n\x1a\n" + b"".join(chunks)


def chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


if __name__ == "__main__":
    sys.exit(main())
