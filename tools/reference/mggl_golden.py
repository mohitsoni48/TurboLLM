#!/usr/bin/env python3
"""Generates the contained-picture goldens of MGGL-C-065 and MGGL-C-067 from their fixtures, never from a build.

Usage:
    python3 -B tools/reference/mggl_golden.py          write the sources, expected pictures, sidecars and SOURCE.json
    python3 -B tools/reference/mggl_golden.py --check  fail if any written file differs from what this produces

Each source is a picture of a given size whose four edges carry bands of distinct colours, each a fixed share of the
shorter side, so they survive the thumbnail's downscale, with a centred square that shows any shift or stretch. A capture
that crops the picture loses at least one band, and one that stretches it changes its aspect ratio, so either fails.
The expected picture is the same drawing at the reference size (longest side 128), which a flow compares with the
drawn picture found in a capture, resized to that size.

Outputs (specs/media-generation/gallery/validation/goldens/):
  band-<w>x<h>.png           the source the gallery seeder registers as the item's stored file
  band-<w>x<h>.expected.png  the expected drawn picture at the reference size
  band-<w>x<h>.bounds.json   item size, reference size, band colours and share, edge mask
  plain-white-1024.png, plain-black-1024.png   the all-white and all-black items of MGGL-C-065.4
  SOURCE.json                this generator's hash, the video command and every output hash
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

import mgnb_png

GOLDENS = Path(__file__).resolve().parents[2] / "specs" / "media-generation" / "gallery" / "validation" / "goldens"
ITEM_SIZES = [(1024, 1024), (2048, 1024), (768, 1344), (1280, 720)]
VIDEO_SOURCE = "band-1280x720"
VIDEO_COMMAND = ("ffmpeg -loop 1 -i band-1280x720.png -t 2 -r 25 -pix_fmt yuv420p -c:v libx264 "
                 "band-1280x720.mp4")
REFERENCE_LONGEST_SIDE = 128
BAND_SHARE = 0.08
CENTRE_SHARE = 0.25
EDGE_MASK_PX = 2
COLOURS = {"top": (220, 40, 40), "right": (40, 170, 70), "bottom": (40, 80, 220), "left": (235, 190, 30),
           "field": (128, 128, 128), "centre": (0, 190, 200)}
PLAIN = {"plain-white-1024.png": (255, 255, 255), "plain-black-1024.png": (0, 0, 0)}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the gallery contained-picture goldens")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    wanted = golden_files()
    if args.check:
        return report_drift(wanted)
    GOLDENS.mkdir(parents=True, exist_ok=True)
    for name, content in wanted.items():
        (GOLDENS / name).write_bytes(content)
    print(f"wrote {len(wanted)} files to {GOLDENS}")
    return 0


def golden_files() -> dict[str, bytes]:
    files = {}
    for width, height in ITEM_SIZES:
        name = f"band-{width}x{height}"
        reference = reference_size(width, height)
        files[f"{name}.png"] = mgnb_png.encode(banded(width, height))
        files[f"{name}.expected.png"] = mgnb_png.encode(banded(*reference))
        files[f"{name}.bounds.json"] = as_json(sidecar(width, height, reference))
    for name, colour in PLAIN.items():
        files[name] = mgnb_png.solid(1024, 1024, colour)
    files["SOURCE.json"] = as_json(source_record(files))
    return files


def reference_size(width: int, height: int) -> tuple[int, int]:
    scale = REFERENCE_LONGEST_SIDE / max(width, height)
    return round(width * scale), round(height * scale)


def banded(width: int, height: int) -> list[list[tuple]]:
    band = max(1, round(BAND_SHARE * min(width, height)))
    centre = round(CENTRE_SHARE * min(width, height))
    centre_box = ((width - centre) // 2, (height - centre) // 2, (width + centre) // 2, (height + centre) // 2)
    return [[colour_at(x, y, width, height, band, centre_box) for x in range(width)] for y in range(height)]


def colour_at(x: int, y: int, width: int, height: int, band: int, centre_box: tuple) -> tuple:
    if y < band:
        return COLOURS["top"]
    if y >= height - band:
        return COLOURS["bottom"]
    if x < band:
        return COLOURS["left"]
    if x >= width - band:
        return COLOURS["right"]
    left, top, right, bottom = centre_box
    return COLOURS["centre"] if left <= x < right and top <= y < bottom else COLOURS["field"]


def sidecar(width: int, height: int, reference: tuple) -> dict:
    return {"item": {"width": width, "height": height},
            "reference": {"width": reference[0], "height": reference[1]},
            "band_share_of_shorter_side": BAND_SHARE, "centre_share_of_shorter_side": CENTRE_SHARE,
            "band_colours": {edge: hex_of(COLOURS[edge]) for edge in ("top", "right", "bottom", "left")},
            "field_colour": hex_of(COLOURS["field"]), "centre_colour": hex_of(COLOURS["centre"]),
            "edge_mask_px": EDGE_MASK_PX}


def source_record(files: dict) -> dict:
    return {"generator": "tools/reference/mggl_golden.py",
            "generator_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "video": {"from": f"{VIDEO_SOURCE}.png", "command": VIDEO_COMMAND, "made_at_test_time": True},
            "outputs": {name: hashlib.sha256(content).hexdigest() for name, content in sorted(files.items())}}


def hex_of(colour: tuple) -> str:
    return "#" + "".join(f"{channel:02x}" for channel in colour)


def as_json(record: dict) -> bytes:
    return (json.dumps(record, indent=2, sort_keys=True) + "\n").encode("utf-8")


def report_drift(wanted: dict) -> int:
    drifted = [name for name, content in wanted.items()
               if not (GOLDENS / name).exists() or (GOLDENS / name).read_bytes() != content]
    for name in drifted:
        print(f"drift: {name}", file=sys.stderr)
    return 1 if drifted else 0


if __name__ == "__main__":
    sys.exit(main())
