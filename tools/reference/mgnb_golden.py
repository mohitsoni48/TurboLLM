#!/usr/bin/env python3
"""Generates the blur golden of MGNB-C-003.6 from its fixture, never from a build.

Usage:
    python3 -B tools/reference/mgnb_golden.py          write the captures, sidecars and SOURCE.json
    python3 -B tools/reference/mgnb_golden.py --check  fail if any written file differs from what this produces

Each capture is the media box of a flagged image in the chat result card, displayed 1:1 at one device pixel per CSS
pixel, from a source image whose red channel steps along x and whose green channel steps along y. The expected pixels
are that source blurred with a Gaussian whose standard deviation (the "radius" of the web platform's blur filter) is
value:mgnb.blur.strength times the shorter displayed side, applied to encoded sRGB values. Two captures, landscape and
portrait, give different shorter sides, so a radius taken from the longer side or a fixed radius fails one of them.

Outputs (specs/media-generation/nsfw-blur/validation/goldens/):
  <capture>.source.png   the fixture the test hook loads as the flagged item's stored file
  <capture>.png          the expected blurred pixels of the media box
  <capture>.bounds.json  media box, edge masks, the label and reveal control masked and checked as centred
  SOURCE.json            this generator's hash, the blur strength read from the spec and every output hash
"""
import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import mgnb_png
from mgnb_spec_tables import ratio

GOLDENS = Path(__file__).resolve().parents[2] / "specs" / "media-generation" / "nsfw-blur" / "validation" / "goldens"
CAPTURES = {"card-flagged-landscape": (480, 270), "card-flagged-portrait": (216, 384)}
LOW, HIGH, BLUE = 30, 230, 90
RED_STEPS = (0.35, 0.65)
GREEN_STEPS = (0.3, 0.7)
EDGE_MASK_SIGMAS = 3
KERNEL_SIGMAS = 4
CENTRE_TOLERANCE_PX = 1


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the nsfw-blur goldens")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    wanted = golden_files(ratio("mgnb.blur.strength"))
    if args.check:
        return report_drift(wanted)
    GOLDENS.mkdir(parents=True, exist_ok=True)
    for name, content in wanted.items():
        (GOLDENS / name).write_bytes(content)
    print(f"wrote {len(wanted)} files to {GOLDENS}")
    return 0


def golden_files(strength: float) -> dict[str, bytes]:
    files = {}
    for name, (width, height) in CAPTURES.items():
        sigma = strength * min(width, height)
        red, green = band(width, RED_STEPS), band(height, GREEN_STEPS)
        files[f"{name}.source.png"] = image(red, green)
        files[f"{name}.png"] = image(blurred(red, sigma), blurred(green, sigma))
        files[f"{name}.bounds.json"] = sidecar(width, height, sigma)
    files["SOURCE.json"] = source_record(files, strength)
    return files


def band(length: int, steps: tuple[float, float]) -> list[int]:
    """HIGH between the two step positions, LOW outside, along one axis."""
    start, end = round(length * steps[0]), round(length * steps[1])
    return [HIGH if start <= position < end else LOW for position in range(length)]


def blurred(values: list[int], sigma: float) -> list[int]:
    """One-dimensional Gaussian blur with edge clamping; the edges are masked, so clamping never decides a pixel."""
    reach = math.ceil(KERNEL_SIGMAS * sigma)
    weights = [math.exp(-(offset * offset) / (2 * sigma * sigma)) for offset in range(-reach, reach + 1)]
    total = sum(weights)
    last = len(values) - 1
    return [math.floor(sum(weight * values[min(max(position + offset, 0), last)]
                           for offset, weight in zip(range(-reach, reach + 1), weights)) / total + 0.5)
            for position in range(len(values))]


def image(red_by_x: list[int], green_by_y: list[int]) -> bytes:
    return mgnb_png.encode([[(red, green, BLUE) for red in red_by_x] for green in green_by_y])


def sidecar(width: int, height: int, sigma: float) -> bytes:
    edge = math.ceil(EDGE_MASK_SIGMAS * sigma)
    body = {
        "surface": "chat result card, flagged image, setting on, not revealed",
        "device_pixel_ratio": 1,
        "media": {"id": "mgnb.surface.card", "x": 0, "y": 0, "w": width, "h": height},
        "blur_sigma_px": round(sigma, 4),
        "masks": [
            {"name": "edge.top", "x": 0, "y": 0, "w": width, "h": edge},
            {"name": "edge.bottom", "x": 0, "y": height - edge, "w": width, "h": edge},
            {"name": "edge.left", "x": 0, "y": 0, "w": edge, "h": height},
            {"name": "edge.right", "x": width - edge, "y": 0, "w": edge, "h": height},
        ],
        "masked_elements": ["mgnb.overlay.label", "mgnb.action.reveal"],
        "centred": {
            "elements": ["mgnb.overlay.label", "mgnb.action.reveal"],
            "each_centre_x": width / 2,
            "group_centre_y": height / 2,
            "tolerance_px": CENTRE_TOLERANCE_PX,
        },
    }
    return (json.dumps(body, indent=2) + "\n").encode()


def source_record(files: dict[str, bytes], strength: float) -> bytes:
    body = {
        "generator": "tools/reference/mgnb_golden.py",
        "generator_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "renderer": "the generator itself, Python standard library only; no browser or font is involved",
        "value:mgnb.blur.strength": strength,
        "outputs_sha256": {name: hashlib.sha256(content).hexdigest() for name, content in sorted(files.items())},
    }
    return (json.dumps(body, indent=2) + "\n").encode()


def report_drift(wanted: dict[str, bytes]) -> int:
    drifted = [name for name, content in wanted.items()
               if not (GOLDENS / name).exists() or (GOLDENS / name).read_bytes() != content]
    for name in drifted:
        print(f"golden drift: {GOLDENS / name}")
    return 1 if drifted else 0


if __name__ == "__main__":
    sys.exit(main())
