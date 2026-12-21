#!/usr/bin/env python3
"""Writes the media-generation/gallery fixtures deterministically, and inspects export files for the flows.

Usage:
    python3 -B tools/reference/mggl_fixtures.py              write the files and manifest.json
    python3 -B tools/reference/mggl_fixtures.py --check      fail if any written file differs from what this produces
    python3 -B tools/reference/mggl_fixtures.py --large DIR  write the test-time large files into DIR (never committed)
    python3 -B tools/reference/mggl_fixtures.py --inspect F  print an export file's form, chat file and entries as JSON

Committed fixtures (specs/media-generation/gallery/validation/fixtures/):
  image-2048x1024.png                 2048x1024 PNG with ComfyUI-style prompt and workflow text chunks (MGGL-C-004.1)
  image-undecodable.png               PNG signature and header, corrupt pixel data (MGGL-C-004.4)
  export-three.turbollm-chat.zip      a with-media export of three items (MGGL-C-040, MGGL-C-052, MGGL-W-003.1)
  import-outside-names.turbollm-chat.zip   entries named ../escape.png and /abs.png, plus one valid item (MGGL-C-042.4)
  import-text-entry.turbollm-chat.zip      a media entry holding text, plus two valid items (MGGL-C-042.5)
  import-unreferenced.turbollm-chat.zip    one valid item and an image no message refers to (MGGL-C-042.6)
  import-no-chat.turbollm-chat.zip         media entries and no chat file (MGGL-C-042.7)
  import-too-many-entries.turbollm-chat.zip  one entry more than value:mggl.import.max_entries (MGGL-C-042.3)
  import-hash-mismatch.turbollm-chat.zip     three items; media/2.png is a PNG by signature, of the described size,
                                             whose SHA-256 differs from its description's (MGGL-C-042.9)
  text-two-descriptions.turbollm-chat.json  a text-only export with two media descriptions (MGGL-C-041.1)
  pre-feature.turbollm-chat.json      a text-only export as written before this feature (MGGL-C-041.2)

Test-time files (--large; sparse where the file system allows):
  video-1gib.mp4, video-1536mib-a.mp4, -b.mp4, -c.mp4    MP4 header padded with zero bytes (MGGL-C-020.5, MGGL-C-033, MGGL-C-036.2)
  import-over-cap.turbollm-chat.zip   one byte over value:mggl.import.max_bytes (MGGL-C-042.1)
  import-bomb-declared.turbollm-chat.zip  three compressed entries declaring 1.5 GiB each (MGGL-C-042.2)
  import-bomb-lying.turbollm-chat.zip     the same entries with a directory declaring 1 MiB each (MGGL-C-042.2, MGGL-C-043.1)
  import-entry-over-limit.turbollm-chat.zip  a media entry of value:mgen.media.max_bytes plus one byte, and a valid image (MGGL-C-042.8)
  import-entry-at-limit.turbollm-chat.zip    a media entry of exactly value:mgen.media.max_bytes (MGGL-C-042.8)
  import-2gib.turbollm-chat.zip       a 2 GiB with-media export for upload memory (MGGL-W-003.2)
The thumbnail video (MGGL-C-004.2) is made by the command in manifest.json, since a playable video needs an encoder.
"""
import argparse
import hashlib
import io
import json
import struct
import sys
import zipfile
import zlib
from pathlib import Path

from mgen_fixtures import MP4_HEAD, PROMPT_METADATA, WORKFLOW_METADATA, chunk, png
from mggl_spec_tables import media_max_bytes, number

FIXTURES = Path(__file__).resolve().parents[2] / "specs" / "media-generation" / "gallery" / "validation" / "fixtures"
ARCHIVE_TIME = (2026, 12, 1, 10, 0, 0)
CHAT_ENTRY = "chat.turbollm-chat.json"
MiB = 1 << 20
BOMB_ENTRY_BYTES = 1536 * MiB
THUMB_VIDEO_COMMAND = ("ffmpeg -f lavfi -i color=c=red:s=1280x720:d=0.04 -f lavfi -i color=c=blue:s=1280x720:d=2 "
                       "-filter_complex concat=n=2:v=1 -r 25 -pix_fmt yuv420p video-red-first.mp4")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write, check or inspect the gallery fixtures")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--large", metavar="DIR", type=Path)
    parser.add_argument("--inspect", metavar="FILE", type=Path)
    args = parser.parse_args(argv)
    if args.inspect:
        print(json.dumps(inspect_export(args.inspect), indent=2))
        return 0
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
    red = png(8, 8, (200, 60, 20), {"prompt": PROMPT_METADATA, "workflow": WORKFLOW_METADATA})
    blue = png(8, 8, (20, 60, 200), {"prompt": PROMPT_METADATA})
    video = MP4_HEAD + bytes(1000)
    three = {"media/1.png": red, "media/2.png": blue, "media/3.mp4": video}
    return {
        "image-2048x1024.png": png(2048, 1024, (30, 120, 60), {"prompt": PROMPT_METADATA, "workflow": WORKFLOW_METADATA}),
        "image-undecodable.png": undecodable_png(),
        "export-three.turbollm-chat.zip": with_media_export(three, three),
        "import-outside-names.turbollm-chat.zip": with_media_export(
            {"../escape.png": red, "/abs.png": blue, "media/1.png": red}, {"../escape.png": red, "/abs.png": blue, "media/1.png": red}),
        "import-text-entry.turbollm-chat.zip": with_media_export(
            {"media/1.png": b'{"not": "an image"}\n', "media/2.png": blue, "media/3.mp4": video},
            {"media/1.png": b'{"not": "an image"}\n', "media/2.png": blue, "media/3.mp4": video}),
        "import-unreferenced.turbollm-chat.zip": with_media_export({"media/1.png": red, "media/extra.png": blue}, {"media/1.png": red}),
        "import-no-chat.turbollm-chat.zip": archive({"media/1.png": red, "media/2.png": blue}),
        "import-too-many-entries.turbollm-chat.zip": too_many_entries(red),
        "import-hash-mismatch.turbollm-chat.zip": with_media_export({**three, "media/2.png": swapped_pixels(blue)}, three),
        "text-two-descriptions.turbollm-chat.json": json_bytes(snapshot([red, blue], entries=None)),
        "pre-feature.turbollm-chat.json": json_bytes(pre_feature_snapshot()),
    }


def swapped_pixels(image: bytes) -> bytes:
    """A PNG of the same byte size and signature as `image` (its IDAT payload reversed), so only the hash differs."""
    start = image.index(b"IDAT") + 4
    length = struct.unpack(">I", image[start - 8:start - 4])[0]
    payload = image[start:start + length][::-1]
    return image[:start] + payload + struct.pack(">I", zlib.crc32(b"IDAT" + payload)) + image[start + length + 4:]


def undecodable_png() -> bytes:
    header = chunk(b"IHDR", struct.pack(">IIBBBBB", 64, 64, 8, 2, 0, 0, 0))
    return b"\x89PNG\r\n\x1a\n" + header + chunk(b"IDAT", b"\x78\x9c\xff\xff not deflate") + chunk(b"IEND", b"")


def with_media_export(stored: dict[str, bytes], described: dict[str, bytes]) -> bytes:
    chat = snapshot(list(described.values()), entries=list(described))
    return archive({CHAT_ENTRY: json_bytes(chat), **stored})


def snapshot(files: list[bytes], entries) -> dict:
    """A chat of one user turn and one assistant turn per described file; entries None gives the text-only form."""
    messages = []
    for index, content in enumerate(files):
        messages.append({"role": "user", "content": f"make picture {index + 1}", "ts": f"2026-12-01T10:0{index}:00.000Z"})
        described = {"type": media_type(content), "mode": "text_to_image", "prompt": f"fixture prompt {index + 1}",
                     "created": f"2026-12-01T10:0{index}:30.000Z"}
        if entries is not None:
            described |= {"entry": entries[index], "bytes": len(content), "sha256": hashlib.sha256(content).hexdigest()}
        messages.append({"role": "assistant", "content": "", "ts": f"2026-12-01T10:0{index}:30.000Z", "media": [described]})
    return {**pre_feature_snapshot(), "messages": messages,
            "files_included": "generated_media" if entries is not None else False}


def media_type(content: bytes) -> str:
    return "video" if content[4:8] == b"ftyp" else "image"


def pre_feature_snapshot() -> dict:
    return {"turbollm_version": "0.0.0-fixture", "exported_at": "2026-12-01T12:00:00.000Z", "format": "export",
            "chat_id": "fixture-chat", "title": "Fixture chat", "model": "fixture-model", "persona": "default",
            "messages": [{"role": "user", "content": "hello", "ts": "2026-12-01T10:00:00.000Z"},
                         {"role": "assistant", "content": "hi", "ts": "2026-12-01T10:00:05.000Z"}],
            "settings_snapshot": {"keepN": 1, "autoSwap": True, "tavilyConfigured": False}, "files_included": False}


def too_many_entries(image: bytes) -> bytes:
    count = number("mggl.import.max_entries")
    media = {f"media/{n}.png": image for n in range(1, count + 1)}
    return with_media_export(media, {"media/1.png": image})


def archive(entries: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as zipped:
        for name, content in entries.items():
            zipped.writestr(zipfile.ZipInfo(name, ARCHIVE_TIME), content)
    return buffer.getvalue()


def json_bytes(body: dict) -> bytes:
    return (json.dumps(body, indent=2) + "\n").encode()


def large_file_sizes() -> dict[str, int]:
    return {"video-1gib.mp4": 1024 * MiB, "video-1536mib-a.mp4": 1536 * MiB, "video-1536mib-b.mp4": 1536 * MiB,
            "video-1536mib-c.mp4": 1536 * MiB}


def write_large_files(directory: Path) -> int:
    directory.mkdir(parents=True, exist_ok=True)
    for name, size in large_file_sizes().items():
        write_padded_video(directory / name, size)
    write_over_cap(directory / "import-over-cap.turbollm-chat.zip")
    write_bomb(directory / "import-bomb-declared.turbollm-chat.zip", BOMB_ENTRY_BYTES)
    write_bomb(directory / "import-bomb-lying.turbollm-chat.zip", BOMB_ENTRY_BYTES)
    rewrite_declared_sizes(directory / "import-bomb-lying.turbollm-chat.zip", 1 * MiB)
    small_image = {"media/2.png": png(8, 8, (20, 60, 200), {})}
    write_video_export(directory / "import-entry-over-limit.turbollm-chat.zip", media_max_bytes() + 1, small_image)
    write_video_export(directory / "import-entry-at-limit.turbollm-chat.zip", media_max_bytes(), {})
    write_video_export(directory / "import-2gib.turbollm-chat.zip", 2048 * MiB - MiB, {})
    print(f"wrote the test-time files to {directory}")
    return 0


def write_padded_video(path: Path, size: int) -> None:
    with open(path, "wb") as file:
        file.write(MP4_HEAD)
        file.truncate(size)


def write_over_cap(path: Path) -> None:
    with open(path, "wb") as file:
        file.write(b"PK\x03\x04")
        file.truncate(number("mggl.import.max_bytes") + 1)


def write_bomb(path: Path, entry_bytes: int) -> None:
    """Three deflated entries (an MP4 header and zero bytes), 4.5 GiB unpacked at the default size in a file of a few
    MiB. rewrite_declared_sizes then makes the lying form, which only counting while reading can refuse."""
    sizes = {f"media/{n}.mp4": entry_bytes for n in (1, 2, 3)}
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as zipped:
        zipped.writestr(zipfile.ZipInfo(CHAT_ENTRY, ARCHIVE_TIME), json_bytes(padded_snapshot(sizes)))
        for name, size in sizes.items():
            info = zipfile.ZipInfo(name, ARCHIVE_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            with zipped.open(info, "w", force_zip64=True) as entry:
                write_padding(entry, size)


def write_video_export(path: Path, video_bytes: int, extra: dict[str, bytes]) -> None:
    """A stored with-media export of one padded video entry, `media/1.mp4`, and any extra small entries."""
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED, allowZip64=True) as zipped:
        zipped.writestr(zipfile.ZipInfo(CHAT_ENTRY, ARCHIVE_TIME), json_bytes(padded_snapshot({"media/1.mp4": video_bytes}, extra)))
        with zipped.open(zipfile.ZipInfo("media/1.mp4", ARCHIVE_TIME), "w", force_zip64=True) as entry:
            write_padding(entry, video_bytes)
        for name, content in extra.items():
            zipped.writestr(zipfile.ZipInfo(name, ARCHIVE_TIME), content)


def padded_snapshot(sizes: dict[str, int], extra: dict[str, bytes] | None = None) -> dict:
    extra = extra or {}
    described = {name: padded_hash(size) for name, size in sizes.items()}
    described |= {name: hashlib.sha256(content).hexdigest() for name, content in extra.items()}
    lengths = {**sizes, **{name: len(content) for name, content in extra.items()}}
    messages = []
    for index, name in enumerate(described):
        messages.append({"role": "assistant", "content": "", "ts": "2026-12-01T10:00:30.000Z",
                         "media": [{"type": "video" if name.endswith(".mp4") else "image", "mode": "text_to_video",
                                    "prompt": f"large fixture {index + 1}", "created": "2026-12-01T10:00:30.000Z",
                                    "entry": name, "bytes": lengths[name], "sha256": described[name]}]})
    return {**pre_feature_snapshot(), "messages": messages, "files_included": "generated_media"}


def padded_hash(size: int) -> str:
    digest = hashlib.sha256(MP4_HEAD)
    feed_zeros(digest.update, size - len(MP4_HEAD))
    return digest.hexdigest()


def write_padding(entry, size: int) -> None:
    entry.write(MP4_HEAD)
    feed_zeros(entry.write, size - len(MP4_HEAD))


def feed_zeros(sink, count: int) -> None:
    block = bytes(8 * MiB)
    while count > 0:
        sink(block[:min(count, len(block))])
        count -= len(block)


def rewrite_declared_sizes(path: Path, declared: int) -> None:
    """Sets the unpacked size every media entry declares, in its central directory record and its local header, to
    `declared`, in the 32-bit field or, where that holds the zip64 marker, in the zip64 extra field."""
    content = bytearray(path.read_bytes())
    position = content.find(b"PK\x01\x02")
    while position != -1:
        name_length, extra_length, comment_length = struct.unpack_from("<HHH", content, position + 28)
        if bytes(content[position + 46:position + 46 + name_length]).startswith(b"media/"):
            set_declared_size(content, position + 24, position + 46 + name_length, declared)
            local = struct.unpack_from("<I", content, position + 42)[0]
            local_name_length = struct.unpack_from("<H", content, local + 26)[0]
            set_declared_size(content, local + 22, local + 30 + local_name_length, declared)
        position = content.find(b"PK\x01\x02", position + 46 + name_length + extra_length + comment_length)
    path.write_bytes(bytes(content))


def set_declared_size(content: bytearray, size_field: int, extra_start: int, declared: int) -> None:
    if struct.unpack_from("<I", content, size_field)[0] != 0xFFFFFFFF:
        struct.pack_into("<I", content, size_field, declared)
    elif content[extra_start:extra_start + 2] == b"\x01\x00":
        struct.pack_into("<Q", content, extra_start + 4, declared)


def inspect_export(path: Path) -> dict:
    """An export's form and contents: the chat file and each entry's size and SHA-256, so flows compare by value."""
    with open(path, "rb") as file:
        head = file.read(4)
    if head != b"PK\x03\x04":
        return {"form": "text", "chat": json.loads(path.read_text(encoding="utf-8"))}
    with zipfile.ZipFile(path) as zipped:
        entries = [{"name": info.filename, "bytes": info.file_size, "sha256": entry_hash(zipped, info)}
                   for info in zipped.infolist() if info.filename != CHAT_ENTRY]
        return {"form": "media", "chat": json.loads(zipped.read(CHAT_ENTRY)), "entries": entries,
                "first_entry": zipped.infolist()[0].filename,
                "compressed": any(info.compress_type != zipfile.ZIP_STORED for info in zipped.infolist())}


def entry_hash(zipped: zipfile.ZipFile, info: zipfile.ZipInfo) -> str:
    digest = hashlib.sha256()
    with zipped.open(info) as entry:
        while block := entry.read(8 * MiB):
            digest.update(block)
    return digest.hexdigest()


def manifest(files: dict[str, bytes]) -> bytes:
    body = {"generator": "tools/reference/mggl_fixtures.py",
            "sha256": {name: hashlib.sha256(content).hexdigest() for name, content in sorted(files.items())},
            "reused": {"generator": "tools/reference/mgen_fixtures.py",
                       "files": ["output-with-metadata.png", "output-second.png", "input-4x4.png", "media-at-limit.mp4", "media-over-limit.mp4"]},
            "generated_at_test_time": {"command": "python3 -B tools/reference/mggl_fixtures.py --large <dir>",
                                       "files": {name: {"bytes": size, "head_hex": MP4_HEAD.hex(), "padding": "zero bytes"}
                                                 for name, size in large_file_sizes().items()},
                                       "archives": ["import-over-cap.turbollm-chat.zip", "import-bomb-declared.turbollm-chat.zip",
                                                    "import-bomb-lying.turbollm-chat.zip", "import-entry-over-limit.turbollm-chat.zip",
                                                    "import-entry-at-limit.turbollm-chat.zip", "import-2gib.turbollm-chat.zip"]},
            "thumbnail_video": {"file": "video-red-first.mp4", "command": THUMB_VIDEO_COMMAND,
                                "first_frame": "solid red (255, 0, 0) within the encoder's tolerance", "later_frames": "solid blue"}}
    return json_bytes(body)


def report_drift(wanted: dict[str, bytes]) -> int:
    drifted = [name for name, content in wanted.items()
               if not (FIXTURES / name).exists() or (FIXTURES / name).read_bytes() != content]
    for name in drifted:
        print(f"fixture drift: {FIXTURES / name}")
    return 1 if drifted else 0


if __name__ == "__main__":
    sys.exit(main())
