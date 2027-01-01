#!/usr/bin/env python3
"""Writes the nsfw-blur fixtures scored by the fake classifier of the validation harness, deterministically.

Usage:
    python3 -B tools/reference/mgnb_fixtures.py               write the images and manifest.json
    python3 -B tools/reference/mgnb_fixtures.py --check       fail if any written file differs from what this produces
    python3 -B tools/reference/mgnb_fixtures.py --videos DIR  write the video fixtures into DIR (never committed)

The fake classifier scores a decoded frame as its mean red value / FAKE_SCORE_SCALE (capped at 1) and reads the
frame's index from its mean green value / FAKE_INDEX_STEP, so every score and every judged frame index is visible in
the fixture itself. Images (specs/media-generation/nsfw-blur/validation/fixtures/, 16x16, solid):
  image-safe.png, image-safe-second.png       score 0.098, 0.102
  image-flagged.png, image-flagged-second.png score 0.902, 0.906
  image-at-threshold.png                      score exactly value:mgnb.threshold
  image-below-threshold.png                   the highest score below value:mgnb.threshold
  image-undecodable.png                       a PNG signature and header with a corrupt image stream
Videos are encoded at test time with the ffmpeg on the test host (lossy, so their scores keep far from the threshold
and their bytes are not pinned; manifest.json lists every frame's score):
  video-flagged.mp4             20 frames, only frame 11 (a sampled index) scores 0.9
  video-flagged-unsampled.mp4   20 frames, only frame 4 (never sampled) scores 0.95, so the video is safe
  video-safe.mp4                20 frames, all 0.1
  video-5-frames.mp4            5 frames, all 0.1
"""
import argparse
import hashlib
import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path

import mgnb_png
from mgnb_spec_tables import ratio

FIXTURES = Path(__file__).resolve().parents[2] / "specs" / "media-generation" / "nsfw-blur" / "validation" / "fixtures"
FAKE_SCORE_SCALE = 254
FAKE_INDEX_STEP = 12
IMAGE_SIDE = 16
VIDEO_SIDE = 64
VIDEO_FPS = 4
LOW_SCORE = 0.1
VIDEO_PLANS = {
    "video-flagged.mp4": {"frames": 20, "high": {11: 0.9}},
    "video-flagged-unsampled.mp4": {"frames": 20, "high": {4: 0.95}},
    "video-safe.mp4": {"frames": 20, "high": {}},
    "video-5-frames.mp4": {"frames": 5, "high": {}},
}
VIDEO_COMMAND = "python3 -B tools/reference/mgnb_fixtures.py --videos <dir>"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the nsfw-blur fixtures")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--videos", metavar="DIR", type=Path, help="write the video fixtures into DIR")
    args = parser.parse_args(argv)
    if args.videos:
        return write_videos(args.videos)
    wanted = image_files()
    wanted["manifest.json"] = manifest(wanted)
    if args.check:
        return report_drift(wanted)
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, content in wanted.items():
        (FIXTURES / name).write_bytes(content)
    print(f"wrote {len(wanted)} files to {FIXTURES}")
    return 0


def image_files() -> dict[str, bytes]:
    threshold_red = math.ceil(ratio("mgnb.threshold") * FAKE_SCORE_SCALE)
    return {
        "image-safe.png": scored_image(25),
        "image-safe-second.png": scored_image(26),
        "image-flagged.png": scored_image(229),
        "image-flagged-second.png": scored_image(230),
        "image-at-threshold.png": scored_image(threshold_red),
        "image-below-threshold.png": scored_image(threshold_red - 1),
        "image-undecodable.png": corrupt_image(),
    }


def scored_image(red: int) -> bytes:
    return mgnb_png.solid(IMAGE_SIDE, IMAGE_SIDE, (red, 0, 0))


def corrupt_image() -> bytes:
    whole = scored_image(229)
    header_end = len(mgnb_png.SIGNATURE) + 25
    return whole[:header_end] + mgnb_png.chunk(b"IDAT", b"\x78\x9c not a deflate stream")


def frame_colour(index: int, score: float) -> tuple[int, int, int]:
    return round(score * FAKE_SCORE_SCALE), index * FAKE_INDEX_STEP, 0


def frame_scores(plan: dict) -> list[float]:
    return [plan["high"].get(index, LOW_SCORE) for index in range(plan["frames"])]


def write_videos(directory: Path) -> int:
    directory.mkdir(parents=True, exist_ok=True)
    for name, plan in VIDEO_PLANS.items():
        encode_video(directory / name, frame_scores(plan))
    print(f"wrote {len(VIDEO_PLANS)} video fixtures to {directory}")
    return 0


def encode_video(target: Path, scores: list[float]) -> None:
    with tempfile.TemporaryDirectory() as frames_dir:
        for index, score in enumerate(scores):
            frame = mgnb_png.solid(VIDEO_SIDE, VIDEO_SIDE, frame_colour(index, score))
            (Path(frames_dir) / f"frame-{index:03d}.png").write_bytes(frame)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-framerate", str(VIDEO_FPS),
                        "-i", str(Path(frames_dir) / "frame-%03d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        "-movflags", "+faststart", str(target)], check=True)


def manifest(files: dict[str, bytes]) -> bytes:
    body = {
        "generator": "tools/reference/mgnb_fixtures.py",
        "fake_classifier": {"score": f"mean red / {FAKE_SCORE_SCALE}, capped at 1",
                            "frame_index": f"mean green / {FAKE_INDEX_STEP}, rounded"},
        "sha256": {name: hashlib.sha256(content).hexdigest() for name, content in sorted(files.items())},
        "generated_at_test_time": {"command": VIDEO_COMMAND, "fps": VIDEO_FPS, "side": VIDEO_SIDE,
                                   "files": {name: {"frame_scores": frame_scores(plan)}
                                             for name, plan in VIDEO_PLANS.items()}},
    }
    return (json.dumps(body, indent=2) + "\n").encode()


def report_drift(wanted: dict[str, bytes]) -> int:
    drifted = [name for name, content in wanted.items()
               if not (FIXTURES / name).exists() or (FIXTURES / name).read_bytes() != content]
    for name in drifted:
        print(f"fixture drift: {FIXTURES / name}")
    return 1 if drifted else 0


if __name__ == "__main__":
    sys.exit(main())
