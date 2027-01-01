#!/usr/bin/env python3
"""Writes the media-generation/chat fixtures deterministically, reusing the parent's PNG writer.

Usage:
    python3 -B tools/reference/mgch_fixtures.py          write the files and manifest.json
    python3 -B tools/reference/mgch_fixtures.py --check  fail if any written file differs from what this produces

Fixtures (specs/media-generation/chat/validation/fixtures/):
  output-wide-16x9.png   a 16x9 output, so an inline result's aspect ratio is measurable (MGCH-C-037.1)
  input-second.png       a second input image distinct from the parent's input-4x4.png (MGCH-C-011.3, MGCH-W-002.2)
  output-landscape-1216x832.png  solid magenta, so a result's frame and any bars beside it are measurable (MGCH-C-093)
  output-portrait-832x1216.png   solid magenta, portrait, so the height bound decides (MGCH-C-093.2)
The parent's fixtures (specs/media-generation/validation/fixtures/) are used by name as well: input-4x4.png,
output-with-metadata.png and output-second.png.

The video outputs are not committed: manifest.json describes `output-2s.mp4` (2 s, 64x36, H.264 in MP4, first frame
solid red, then solid blue) and `output-portrait-2s.mp4` (2 s, 480x832, solid magenta, MGCH-C-093.4), which the
comfy-stub harness writes at test time with the test host's video encoder.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

from mgen_fixtures import png

FIXTURES = Path(__file__).resolve().parents[2] / "specs" / "media-generation" / "chat" / "validation" / "fixtures"
VIDEO_AT_TEST_TIME = {
    "output-2s.mp4": {"duration_s": 2, "width": 64, "height": 36, "container": "MP4", "codec": "H.264",
                      "first_frame": "solid red", "later_frames": "solid blue"},
    "output-portrait-2s.mp4": {"duration_s": 2, "width": 480, "height": 832, "container": "MP4", "codec": "H.264",
                               "first_frame": "solid magenta", "later_frames": "solid magenta"},
}
FRAME_MAGENTA = (255, 0, 255)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the chat fixtures")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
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
        "output-wide-16x9.png": png(16, 9, (30, 140, 70), {}),
        "input-second.png": png(4, 4, (230, 200, 40), {}),
        "output-landscape-1216x832.png": png(1216, 832, FRAME_MAGENTA, {}),
        "output-portrait-832x1216.png": png(832, 1216, FRAME_MAGENTA, {}),
    }


def manifest(files: dict[str, bytes]) -> bytes:
    body = {"generator": "tools/reference/mgch_fixtures.py",
            "sha256": {name: hashlib.sha256(content).hexdigest() for name, content in sorted(files.items())},
            "parent_fixtures_used": ["input-4x4.png", "output-with-metadata.png", "output-second.png"],
            "generated_at_test_time": {"writer": "comfy-stub harness, test host video encoder",
                                       "files": VIDEO_AT_TEST_TIME}}
    return (json.dumps(body, indent=2) + "\n").encode()


def report_drift(wanted: dict[str, bytes]) -> int:
    drifted = [name for name, content in wanted.items()
               if not (FIXTURES / name).exists() or (FIXTURES / name).read_bytes() != content]
    for name in drifted:
        print(f"fixture drift: {FIXTURES / name}")
    return 1 if drifted else 0


if __name__ == "__main__":
    sys.exit(main())
