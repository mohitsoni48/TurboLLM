"""Whether an engine archive installs, and which refusal it gets (DLSF-C-040, DLSF-C-041, DLSF-C-107).

Input: {"path": "upload" | "release", "upload_bytes": n (upload only; default: small), "well_formed": bool (default
        true), "listed_entries": n (default: the number of members), "members": [{"name", "method": 0 | 8 | other,
        "encrypted": bool, "declared_size": n, "actual_size": n (default declared), "crc_ok": bool (default true),
        "link_to": member name | outside path | null, "install_marker": bool (named as one of the app's install
        markers), "content": "engine_program" (the member holds the program the engine probe accepts)}],
        "zip64": bool (the archive is written with Zip64 records; the verdict is the same)}
Output: {"installs": true} for an upload, {"installs": true, "written": [names]} for a release (file members, link
        members as copies of the member they name inside the archive, links outside and install markers left out),
     or {"refused": {...}}: for an upload "status" and "code"; for a release "code" where the spec names it
        (`bad_zip` for a path leaving the destination); and "before_unpack" when the refusal comes before any member
        is unpacked.
Caps: `value:dlsf.zip.max_upload_bytes`, `value:dlsf.zip.max_entry_bytes`, `value:dlsf.zip.max_total_bytes` (link
copies included), `value:dlsf.zip.max_entries`.
"""
import posixpath

from dlsf_spec_tables import number

STORED, DEFLATE = 0, 8


class Refusal(Exception):
    def __init__(self, status: int, code: str, before_unpack: bool):
        super().__init__(code)
        self.status, self.code, self.before_unpack = status, code, before_unpack


def evaluate(case: dict) -> dict:
    try:
        written = install(case)
    except Refusal as refusal:
        return {"refused": refused(case["path"], refusal)}
    return {"installs": True} if case["path"] == "upload" else {"installs": True, "written": written}


def refused(path: str, refusal: Refusal) -> dict:
    if path == "upload":
        return {"status": refusal.status, "code": refusal.code, "before_unpack": refusal.before_unpack}
    named = {"code": refusal.code} if refusal.code == "bad_zip" else {}
    return {**named, "before_unpack": refusal.before_unpack}


def install(case: dict) -> list[str]:
    if case["path"] == "upload" and case.get("upload_bytes", 0) > number("dlsf.zip.max_upload_bytes"):
        raise Refusal(413, "zip_too_large", True)
    members = [member for member in read_directory(case) if not member.get("install_marker", False)]
    if case["path"] == "release":
        for member in members:
            if leaves_destination(member["name"]):
                raise Refusal(400, "bad_zip", True)
    copies = link_copies(members)
    files = [member for member in members if member.get("link_to") is None]
    if sum(member["declared_size"] for member in files + list(copies.values())) > number("dlsf.zip.max_total_bytes"):
        raise Refusal(413, "zip_too_large", True)
    for member in files:
        unpack(member)
    return sorted([member["name"] for member in files] + list(copies))


def read_directory(case: dict) -> list[dict]:
    """The central directory, every cap checked before any member is unpacked."""
    members = case["members"]
    if not case.get("well_formed", True) or case.get("listed_entries", len(members)) > number("dlsf.zip.max_entries"):
        raise Refusal(400, "bad_zip", True)
    total = 0
    for member in members:
        if member.get("encrypted", False):
            raise Refusal(400, "encrypted_zip", True)
        if member["method"] not in (STORED, DEFLATE):
            raise Refusal(400, "unsupported_compression", True)
        if member["declared_size"] > number("dlsf.zip.max_entry_bytes"):
            raise Refusal(413, "zip_too_large", True)
        total += member["declared_size"]
        if total > number("dlsf.zip.max_total_bytes"):
            raise Refusal(413, "zip_too_large", True)
    return members


def link_copies(members: list[dict]) -> dict[str, dict]:
    """Each link member naming a file member inside the archive, mapped to that member."""
    by_name = {member["name"]: member for member in members if member.get("link_to") is None}
    copies = {}
    for member in members:
        target = member.get("link_to")
        if target is None:
            continue
        resolved = posixpath.normpath(posixpath.join(posixpath.dirname(member["name"]), target))
        if not posixpath.isabs(target) and not leaves_destination(resolved) and resolved in by_name:
            copies[member["name"]] = by_name[resolved]
    return copies


def unpack(member: dict) -> None:
    if member.get("actual_size", member["declared_size"]) > member["declared_size"]:
        raise Refusal(413, "zip_too_large", False)
    if not member.get("crc_ok", True):
        raise Refusal(400, "zip_crc_mismatch", False)


def leaves_destination(name: str) -> bool:
    normal = posixpath.normpath(name)
    return normal == ".." or normal.startswith("../") or posixpath.isabs(name)
