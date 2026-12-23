#!/usr/bin/env python3
"""Writes the downloads-safety fixtures deterministically.

Usage:
    python3 -B tools/reference/dlsf_fixtures.py             write the committed fixtures
    python3 -B tools/reference/dlsf_fixtures.py --check     fail if a committed fixture differs from what this produces
    python3 -B tools/reference/dlsf_fixtures.py --zips DIR [--install-marker NAME] [--engine-program FILE]
        write DIR/<case-id>.zip for every case of vectors/dlsf_zip_verdict.json, built from the case's input
    python3 -B tools/reference/dlsf_fixtures.py --large DIR [--engine-program FILE]
        write the test-time large files into DIR (never committed)

Committed fixtures (specs/downloads-safety/validation/fixtures/):
  download-list-before.json   the download list as the version before this refactor writes it, from the input of
                              vector dlsf_restore/rl-004 (`${model_dir}` and `${comfy_models}` replaced at test time)
  gguf-one-tensor.gguf        a GGUF whose header names one 4096-byte tensor, so a copy cut before its data ends is
                              detectably short (DLSF-C-005.4)

Archives (--zips): a member's bytes are `engine_program` content (the program the test's engine probe accepts, given by
--engine-program; a stand-in text otherwise) or deterministic filler of `actual_size` bytes. `declared_size` is written
as the member's uncompressed size, so a member whose actual size is larger expands past it; `crc_ok: false` writes a
wrong CRC-32; `encrypted` sets the encryption flag; a method other than 0 or 8 is written as declared with stored
bytes; `link_to` writes a link member (Unix mode 0120777) whose content is the link text (padded to `link_text_bytes`
as dlsf_zip_verdict.link_text says) and whose declared size is `declared_size`; `listed_entries` pads the
directory with empty members; `well_formed: false` drops the end-of-directory record; `zip64` writes Zip64 records;
`upload_bytes` pads the archive to that exact size with a stored member of zeros (sparse where the file system
allows). Members declaring more than they hold are written with their actual bytes only: one over a cap is refused
before unpacking, and one the install unpacks is refused for its short count; the engine program member declares its
own length.

Large files (--large):
  model-1gib.gguf                 value:dlsf.measure.large_file_bytes, deterministic, GGUF magic first (DLSF-C-022, DLSF-C-050.8)
  engine-stored-1536mib.zip       value:dlsf.measure.large_archive_bytes engine zip with one stored member of most of it (DLSF-C-042.1)
  release-stored-1536mib.zip      the same as a release zip (DLSF-C-042.2)
  release-deflated-1536mib.zip    one deflated member of value:dlsf.measure.large_archive_bytes uncompressed (DLSF-C-042.4)
  release-link-2gib.zip           a release zip of zv-016's members plus lib/libggml.so.1, a deflated link member declaring
                                  and producing value:dlsf.zip.max_entry_bytes of text (DLSF-C-043.4)
Each large file's SHA-256 (and each member's) is printed as JSON, so a test compares bytes without keeping a copy.
"""
import argparse
import hashlib
import json
import struct
import sys
import zlib
from pathlib import Path

from dlsf_spec_tables import number
from dlsf_zip_verdict import link_text

ROOT = Path(__file__).resolve().parents[2]
VALIDATION = ROOT / "specs" / "downloads-safety" / "validation"
FIXTURES = VALIDATION / "fixtures"
MiB = 1 << 20
DOS_TIME, DOS_DATE = 0x5000, 0x5B81  # 2025-12-01 10:00:00, fixed so archives are byte-identical on every run
UNIX_LINK_MODE = 0o120777
UNIX_FILE_MODE = 0o100644
UNIX_PROGRAM_MODE = 0o100755
MADE_BY_UNIX = 3 << 8 | 20
NEEDS_ZIP64 = 45
STAND_IN_ENGINE = b"#!/bin/sh\necho 'version: 1 (stand-in)'\n"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Write or check the downloads-safety fixtures")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--zips", metavar="DIR", type=Path)
    parser.add_argument("--large", metavar="DIR", type=Path)
    parser.add_argument("--install-marker", default="install-marker")
    parser.add_argument("--engine-program", type=Path)
    args = parser.parse_args(argv)
    engine = args.engine_program.read_bytes() if args.engine_program else STAND_IN_ENGINE
    if args.zips:
        write_case_archives(args.zips, args.install_marker, engine)
        return 0
    if args.large:
        print(json.dumps(write_large(args.large, engine), indent=1))
        return 0
    return check_committed() if args.check else write_committed()


def committed() -> dict[str, bytes]:
    return {"download-list-before.json": download_list_before(), "gguf-one-tensor.gguf": gguf_one_tensor()}


def write_committed() -> int:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, content in committed().items():
        (FIXTURES / name).write_bytes(content)
    return 0


def check_committed() -> int:
    drifted = [name for name, content in committed().items()
               if not (FIXTURES / name).exists() or (FIXTURES / name).read_bytes() != content]
    for name in drifted:
        print(f"fixture drift: {FIXTURES / name}", file=sys.stderr)
    return 1 if drifted else 0


def vector_case(stem: str, case_id: str) -> dict:
    cases = json.loads((VALIDATION / "vectors" / f"{stem}.json").read_text(encoding="utf-8"))["cases"]
    return next(case for case in cases if case["id"] == case_id)


def download_list_before() -> bytes:
    entries = vector_case("dlsf_restore", "rl-004")["input"]["list"]
    return (json.dumps({"version": 1, "entries": entries}, indent=2) + "\n").encode("utf-8")


def gguf_one_tensor() -> bytes:
    """GGUF version 3, no metadata, one F32 tensor of 1024 elements at offset 0, data aligned to 32 bytes."""
    name = b"t"
    header = b"GGUF" + struct.pack("<IQQ", 3, 1, 0)
    tensor_info = struct.pack("<Q", len(name)) + name + struct.pack("<I", 1) + struct.pack("<Q", 1024)
    tensor_info += struct.pack("<IQ", 0, 0)
    head = header + tensor_info
    padding = b"\0" * (-len(head) % 32)
    data = b"".join(struct.pack("<f", float(index)) for index in range(1024))
    return head + padding + data


def write_case_archives(directory: Path, install_marker: str, engine: bytes) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    for case in json.loads((VALIDATION / "vectors" / "dlsf_zip_verdict.json").read_text(encoding="utf-8"))["cases"]:
        write_archive(directory / f"{case['id']}.zip", case["input"], install_marker, engine)


def write_archive(path: Path, description: dict, install_marker: str, engine: bytes) -> None:
    members = [planned_member(member, install_marker, engine) for member in description["members"]]
    members += [planned_member({"name": f"pad/{index:05d}", "method": 0, "declared_size": 0}, install_marker, engine)
                for index in range(description.get("listed_entries", len(members)) - len(members))]
    writer = ZipWriter(path, zip64=description.get("zip64", False))
    for member in members:
        writer.add(member)
    if "upload_bytes" in description:
        writer.pad_to(description["upload_bytes"])
    writer.close(well_formed=description.get("well_formed", True))


def planned_member(member: dict, install_marker: str, engine: bytes) -> dict:
    name = install_marker if member.get("install_marker") else member["name"]
    if member.get("link_to") is not None:
        content = link_text(member).encode("utf-8")
    elif member.get("content") == "engine_program":
        content = engine
    else:
        content = filler(name, min(member.get("actual_size", member["declared_size"]), member["declared_size"] + 4096))
    declared = len(content) if member.get("content") == "engine_program" else member["declared_size"]
    return {"name": name, "method": member["method"], "content": content, "declared_size": declared,
            "is_link": member.get("link_to") is not None, "is_program": member.get("content") == "engine_program",
            "encrypted": member.get("encrypted", False), "crc_ok": member.get("crc_ok", True)}


def filler(name: str, size: int) -> bytes:
    seed = hashlib.sha256(name.encode("utf-8")).digest()
    return (seed * (size // len(seed) + 1))[:size]


class ZipWriter:
    """A minimal zip writer that can write the malformed members the refusal checks need."""

    def __init__(self, path: Path, zip64: bool):
        self.file = path.open("wb")
        self.zip64 = zip64
        self.directory: list[bytes] = []

    def add(self, member: dict) -> None:
        content = member["content"]
        data = deflate(content) if member["method"] == 8 else content
        crc = zlib.crc32(content) ^ (0 if member["crc_ok"] else 0xFFFFFFFF)
        self.write_entry(member, data, crc, member["declared_size"])

    def write_entry(self, member: dict, data: bytes, crc: int, size: int) -> None:
        offset = self.file.tell()
        name = member["name"].encode("utf-8")
        flags = 0x1 if member["encrypted"] else 0
        version = NEEDS_ZIP64 if self.zip64 else 20
        sizes = (0xFFFFFFFF, 0xFFFFFFFF) if self.zip64 else (len(data), size)
        local_extra = struct.pack("<HHQQ", 1, 16, size, len(data)) if self.zip64 else b""
        self.file.write(struct.pack("<IHHHHHIIIHH", 0x04034B50, version, flags, member["method"], DOS_TIME, DOS_DATE,
                                    crc, sizes[0], sizes[1], len(name), len(local_extra)) + name + local_extra + data)
        mode = UNIX_LINK_MODE if member["is_link"] else UNIX_PROGRAM_MODE if member["is_program"] else UNIX_FILE_MODE
        central_extra = struct.pack("<HHQQQ", 1, 24, size, len(data), offset) if self.zip64 else b""
        central_offset = 0xFFFFFFFF if self.zip64 else offset
        self.directory.append(struct.pack("<IHHHHHHIIIHHHHHII", 0x02014B50, MADE_BY_UNIX, version, flags,
                                          member["method"], DOS_TIME, DOS_DATE, crc, sizes[0], sizes[1], len(name),
                                          len(central_extra), 0, 0, 0, mode << 16, central_offset)
                              + name + central_extra)

    def pad_to(self, total: int) -> None:
        """Adds one stored member of zeros so the finished archive is exactly `total` bytes long."""
        name = b"pad.bin"
        tail = sum(len(entry) for entry in self.directory) + 46 + len(name) + 22
        size = total - self.file.tell() - (30 + len(name)) - tail
        crc = crc32_of_zeros(size)
        offset = self.file.tell()
        self.file.write(struct.pack("<IHHHHHIIIHH", 0x04034B50, 20, 0, 0, DOS_TIME, DOS_DATE, crc, size, size,
                                    len(name), 0) + name)
        self.file.seek(size, 1)
        self.file.truncate()
        self.directory.append(struct.pack("<IHHHHHHIIIHHHHHII", 0x02014B50, MADE_BY_UNIX, 20, 0, 0, DOS_TIME,
                                          DOS_DATE, crc, size, size, len(name), 0, 0, 0, 0, UNIX_FILE_MODE << 16,
                                          offset) + name)

    def close(self, well_formed: bool) -> None:
        start = self.file.tell()
        for entry in self.directory:
            self.file.write(entry)
        if well_formed:
            self.write_end(start, self.file.tell() - start)
        self.file.close()

    def write_end(self, start: int, size: int) -> None:
        count = len(self.directory)
        if self.zip64:
            record = self.file.tell()
            self.file.write(struct.pack("<IQHHIIQQQQ", 0x06064B50, 44, NEEDS_ZIP64, NEEDS_ZIP64, 0, 0, count, count,
                                        size, start))
            self.file.write(struct.pack("<IIQI", 0x07064B50, 0, record, 1))
            count, size, start = 0xFFFF, 0xFFFFFFFF, 0xFFFFFFFF
        self.file.write(struct.pack("<IHHHHIIH", 0x06054B50, 0, 0, min(count, 0xFFFF), min(count, 0xFFFF), size,
                                    start, 0))


def deflate(content: bytes) -> bytes:
    compressor = zlib.compressobj(6, zlib.DEFLATED, -15)
    return compressor.compress(content) + compressor.flush()


def crc32_of_zeros(size: int) -> int:
    crc, block = 0, bytes(MiB)
    for _ in range(size // MiB):
        crc = zlib.crc32(block, crc)
    return zlib.crc32(bytes(size % MiB), crc)


def write_large(directory: Path, engine: bytes) -> dict:
    directory.mkdir(parents=True, exist_ok=True)
    return {
        "model-1gib.gguf": write_model(directory / "model-1gib.gguf", number("dlsf.measure.large_file_bytes")),
        "engine-stored-1536mib.zip": write_large_archive(directory / "engine-stored-1536mib.zip", engine, method=0),
        "release-stored-1536mib.zip": write_large_archive(directory / "release-stored-1536mib.zip", engine, method=0),
        "release-deflated-1536mib.zip": write_large_archive(directory / "release-deflated-1536mib.zip", engine, method=8),
        "release-link-2gib.zip": write_large_link_archive(directory / "release-link-2gib.zip", engine),
    }


def large_blocks(size: int, compressible: bool):
    """Deterministic bytes, one MiB at a time: each MiB a hash of its index, repeated (or a text line when compressible)."""
    for index in range((size + MiB - 1) // MiB):
        unit = f"block {index:010d}\n".encode() if compressible else hashlib.sha256(index.to_bytes(8, "little")).digest()
        block = (unit * (MiB // len(unit) + 1))[:MiB]
        yield block[:min(MiB, size - index * MiB)]


def write_model(path: Path, size: int) -> dict:
    digest = hashlib.sha256()
    with path.open("wb") as out:
        head = b"GGUF" + struct.pack("<IQQ", 3, 0, 0)
        for index, block in enumerate(large_blocks(size, compressible=False)):
            chunk = head + block[len(head):] if index == 0 else block
            out.write(chunk)
            digest.update(chunk)
    return {"bytes": size, "sha256": digest.hexdigest()}


def write_large_archive(path: Path, engine: bytes, method: int) -> dict:
    """An archive with the engine program and one large member, streamed with a patched local header."""
    archive_size = number("dlsf.measure.large_archive_bytes")
    member_size = archive_size if method == 8 else archive_size - MiB
    writer = ZipWriter(path, zip64=False)
    writer.add(planned_member({"name": "bin/llama-server", "method": 0, "declared_size": len(engine),
                               "content": "engine_program"}, "", engine))
    member_digest = stream_member(writer, "lib/blob.bin", member_size, method)
    writer.close(well_formed=True)
    return {"bytes": path.stat().st_size, "member": "lib/blob.bin", "member_bytes": member_size,
            "member_sha256": member_digest, "sha256": file_sha256(path)}


def write_large_link_archive(path: Path, engine: bytes) -> dict:
    """zv-016's release members plus one deflated link member whose text is value:dlsf.zip.max_entry_bytes long."""
    writer = ZipWriter(path, zip64=False)
    for member in vector_case("dlsf_zip_verdict", "zv-016")["input"]["members"]:
        writer.add(planned_member(member, "", engine))
    stream_member(writer, "lib/libggml.so.1", number("dlsf.zip.max_entry_bytes"), method=8, mode=UNIX_LINK_MODE)
    writer.close(well_formed=True)
    return {"bytes": path.stat().st_size, "link": "lib/libggml.so.1", "link_text_bytes": number("dlsf.zip.max_entry_bytes"),
            "written": vector_case("dlsf_zip_verdict", "zv-016")["expect"]["written"], "sha256": file_sha256(path)}


def stream_member(writer: ZipWriter, name: str, size: int, method: int, mode: int = UNIX_FILE_MODE) -> str:
    encoded = name.encode("utf-8")
    offset = writer.file.tell()
    writer.file.write(b"\0" * (30 + len(encoded)))
    crc, digest, written = 0, hashlib.sha256(), 0
    compressor = zlib.compressobj(1, zlib.DEFLATED, -15) if method == 8 else None
    for block in large_blocks(size, compressible=method == 8):
        crc, written = zlib.crc32(block, crc), written + len(block)
        digest.update(block)
        writer.file.write(compressor.compress(block) if compressor else block)
    if compressor:
        writer.file.write(compressor.flush())
    compressed = writer.file.tell() - offset - 30 - len(encoded)
    end = writer.file.tell()
    writer.file.seek(offset)
    writer.file.write(struct.pack("<IHHHHHIIIHH", 0x04034B50, 20, 0, method, DOS_TIME, DOS_DATE, crc, compressed, size,
                                  len(encoded), 0) + encoded)
    writer.file.seek(end)
    writer.directory.append(struct.pack("<IHHHHHHIIIHHHHHII", 0x02014B50, MADE_BY_UNIX, 20, 0, method, DOS_TIME,
                                        DOS_DATE, crc, compressed, size, len(encoded), 0, 0, 0, 0,
                                        mode << 16, offset) + encoded)
    return digest.hexdigest()


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(MiB), b""):
            digest.update(block)
    return digest.hexdigest()


if __name__ == "__main__":
    sys.exit(main())
