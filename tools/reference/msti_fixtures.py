#!/usr/bin/env python3
"""Writes the media-store-integrity fixtures deterministically.

Usage:
    python3 -B tools/reference/msti_fixtures.py              write the committed files and manifest.json
    python3 -B tools/reference/msti_fixtures.py --check      fail if any committed file differs from what this writes
    python3 -B tools/reference/msti_fixtures.py --large DIR  write the test-time files into DIR (never committed)

Committed fixtures (specs/media-store-integrity/validation/fixtures/):
  video-small.webm   4096 bytes: a WebM header (EBML, DocType webm), segment Info of 2 s and one 64x48 video track,
                     padded with a Void element; sniffed as video/webm (MSTI-C-004.9)
  image-4096.png     4096 bytes: an 8x8 PNG followed by zero bytes after its end chunk (MSTI-C-004.1)

Test-time files (--large):
  image-8mib-1.png ... image-8mib-6.png   8 MiB each, distinct: an 8x8 PNG of its own colour padded with zero bytes,
                                           for the concurrent store and sweep flows (MSTI-C-002.9, MSTI-C-002.10)
The playable seek video (MSTI-C-005.2) is made by the command in manifest.json, since a playable video needs an
encoder; the 1 GiB video is media-generation/gallery's video-1gib.mp4 (mggl_fixtures.py --large).
"""
import argparse
import hashlib
import json
import struct
import sys
import zlib
from pathlib import Path

FIXTURES = Path(__file__).resolve().parents[2] / "specs" / "media-store-integrity" / "validation" / "fixtures"
MiB = 1024 * 1024
SMALL_BYTES = 4096
LARGE_BYTES = 8 * MiB
LARGE_COLOURS = [(200, 30, 30), (30, 200, 30), (30, 30, 200), (200, 200, 30), (30, 200, 200), (200, 30, 200)]
SEEK_VIDEO_COMMAND = ("ffmpeg -y -f lavfi -i testsrc2=size=1280x720:rate=30 -t 60 -c:v libx264 -preset ultrafast "
                      "-pix_fmt yuv420p -b:v 12M -minrate 12M -maxrate 12M -bufsize 6M -x264-params nal-hrd=cbr "
                      "-movflags +faststart video-seek.mp4")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="media-store-integrity fixtures")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--large", metavar="DIR")
    args = parser.parse_args(argv)
    if args.large:
        write_large(Path(args.large))
        return 0
    files = committed_files()
    files["manifest.json"] = manifest(files)
    if args.check:
        return check_committed(files)
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        (FIXTURES / name).write_bytes(content)
    print(f"wrote {len(files)} files to {FIXTURES}")
    return 0


def committed_files() -> dict[str, bytes]:
    return {"video-small.webm": small_webm(), "image-4096.png": padded_png((90, 140, 220), SMALL_BYTES)}


def check_committed(files: dict[str, bytes]) -> int:
    differing = [name for name, content in files.items() if not (FIXTURES / name).is_file() or (FIXTURES / name).read_bytes() != content]
    for name in differing:
        print(f"differs from the generator: {name}", file=sys.stderr)
    return 1 if differing else 0


def write_large(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    for number, colour in enumerate(LARGE_COLOURS, start=1):
        (directory / f"image-8mib-{number}.png").write_bytes(padded_png(colour, LARGE_BYTES))
    print(f"wrote {len(LARGE_COLOURS)} test-time files to {directory}")


def manifest(files: dict[str, bytes]) -> bytes:
    body = {
        "generator": "tools/reference/msti_fixtures.py",
        "sha256": {name: hashlib.sha256(content).hexdigest() for name, content in files.items()},
        "bytes": {name: len(content) for name, content in files.items()},
        "test_time": {
            "large": [f"image-8mib-{n}.png" for n in range(1, len(LARGE_COLOURS) + 1)],
            "seek_video": {"file": "video-seek.mp4", "command": SEEK_VIDEO_COMMAND,
                           "properties": "H.264 in MP4 with its index at the start, 60 s, at least 64 MiB"},
            "gigabyte_video": {"file": "video-1gib.mp4", "generator": "tools/reference/mggl_fixtures.py --large"},
        },
        "parent_fixtures_used": ["output-with-metadata.png", "output-second.png", "video-with-metadata.mp4"],
    }
    return (json.dumps(body, indent=1, sort_keys=True) + "\n").encode("utf-8")


def small_webm() -> bytes:
    header = ebml(0x1A45DFA3, b"".join([
        ebml(0x4286, uint(1)), ebml(0x42F7, uint(1)), ebml(0x42F2, uint(4)), ebml(0x42F3, uint(8)),
        ebml(0x4282, b"webm"), ebml(0x4287, uint(4)), ebml(0x4285, uint(2)),
    ]))
    info = ebml(0x1549A966, ebml(0x2AD7B1, uint(1_000_000)) + ebml(0x4489, struct.pack(">d", 2000.0)))
    video = ebml(0xE0, ebml(0xB0, uint(64)) + ebml(0xBA, uint(48)))
    tracks = ebml(0x1654AE6B, ebml(0xAE, ebml(0xD7, uint(1)) + ebml(0x83, uint(1)) + ebml(0x86, b"V_VP9") + video))
    segment_head = info + tracks
    void_size = SMALL_BYTES - len(header) - len(element_id(0x18538067)) - 8 - len(segment_head) - 1 - 8
    segment = ebml(0x18538067, segment_head + ebml(0xEC, bytes(void_size)))
    content = header + segment
    if len(content) != SMALL_BYTES:
        raise AssertionError(f"video-small.webm is {len(content)} bytes, not {SMALL_BYTES}")
    return content


def ebml(identifier: int, payload: bytes) -> bytes:
    """One EBML element with an eight-byte size, so every element's length is known in advance."""
    return element_id(identifier) + b"\x01" + len(payload).to_bytes(7, "big") + payload


def element_id(identifier: int) -> bytes:
    return identifier.to_bytes((identifier.bit_length() + 7) // 8, "big")


def uint(value: int) -> bytes:
    return value.to_bytes(max(1, (value.bit_length() + 7) // 8), "big")


def padded_png(colour: tuple[int, int, int], total_bytes: int) -> bytes:
    image = png(8, 8, colour)
    if len(image) > total_bytes:
        raise AssertionError("the PNG is larger than the padded size")
    return image + bytes(total_bytes - len(image))


def png(width: int, height: int, colour: tuple[int, int, int]) -> bytes:
    row = b"\x00" + bytes(colour) * width
    pixels = zlib.compress(row * height, 9)
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", pixels) + chunk(b"IEND", b"")


def chunk(kind: bytes, payload: bytes) -> bytes:
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))


if __name__ == "__main__":
    sys.exit(main())
