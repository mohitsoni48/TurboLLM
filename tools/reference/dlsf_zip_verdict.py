"""Whether an engine archive installs, the files it writes, and which refusal it gets (DLSF-C-040, DLSF-C-041,
DLSF-C-043, DLSF-C-107).

Input: {"path": "upload" | "release", "upload_bytes": n (upload only; default: small), "well_formed": bool (default
        true), "listed_entries": n (default: the number of members), "members": [{"name", "method": 0 | 8 | other,
        "encrypted": bool, "declared_size": n, "actual_size": n (default declared), "crc_ok": bool (default true),
        "link_to": member path | outside path (a link member), "link_text_bytes": n (a link's text is link_to
        preceded by "./" segments to exactly n bytes; default: link_to alone), "install_marker": bool (named as one of
        the app's install markers), "content": "engine_program" (the member holds the program the engine probe
        accepts)}], "zip64": bool (the archive is written with Zip64 records; the verdict is the same)}
        A link member's `declared_size` is the text length its header declares, and its text is what it produces.
Output: {"installs": true, "written": [names]}: for a release the paths under the destination, for an upload the file
        names in the flat install folder (the daemon's own marker left out); file members, link members as copies of
        the member they name, links that dangle, leave the archive or exceed `value:dlsf.zip.max_link_bytes` left out.
     or {"refused": {...}}: for an upload "status" and "code"; for a release "code" where the spec names it
        (`bad_zip` for a path leaving the destination); and "before_unpack" when the refusal comes before any member
        is unpacked.
The upload unpacks only the members the installer selects on Linux (DLSF-SF-3): every member of the server binary's
folder, and Linux shared libraries elsewhere; a link is resolved by its text's file name within that selection. A
release unpacks every member. Upload contracts therefore run on Linux, as release extraction does.
Caps: `value:dlsf.zip.max_upload_bytes`, `value:dlsf.zip.max_entry_bytes`, `value:dlsf.zip.max_total_bytes` (link
copies included), `value:dlsf.zip.max_entries`, `value:dlsf.zip.max_link_bytes`.
"""
import posixpath
import re

from dlsf_spec_tables import number

STORED, DEFLATE = 0, 8
SERVER_BINARY = "llama-server"
LINUX_LIBRARY = re.compile(r"\.so(\.\d+)*$", re.IGNORECASE)
LINK_PAD = "./"


class Refusal(Exception):
    def __init__(self, status: int, code: str, before_unpack: bool):
        super().__init__(code)
        self.status, self.code, self.before_unpack = status, code, before_unpack


def evaluate(case: dict) -> dict:
    try:
        written = install(case)
    except Refusal as refusal:
        return {"refused": refused(case["path"], refusal)}
    return {"installs": True, "written": written}


def refused(path: str, refusal: Refusal) -> dict:
    if path == "upload":
        return {"status": refusal.status, "code": refusal.code, "before_unpack": refusal.before_unpack}
    named = {"code": refusal.code} if refusal.code == "bad_zip" else {}
    return {**named, "before_unpack": refusal.before_unpack}


def install(case: dict) -> list[str]:
    if case["path"] == "upload" and case.get("upload_bytes", 0) > number("dlsf.zip.max_upload_bytes"):
        raise Refusal(413, "zip_too_large", True)
    members = [member for member in read_directory(case) if not member.get("install_marker", False)]
    return extract_release(members) if case["path"] == "release" else install_upload(members)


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


def extract_release(members: list[dict]) -> list[str]:
    for member in members:
        if leaves_destination(member["name"]):
            raise Refusal(400, "bad_zip", True)
    files = [member for member in members if not is_link(member)]
    by_path = {member["name"]: member for member in files}
    copies = {link["name"]: by_path[target] for link in members if is_link(link)
              if (target := release_link_target(link)) in by_path}
    unpack_all(files, copies)
    return sorted([member["name"] for member in files] + list(copies))


def release_link_target(link: dict) -> str | None:
    """The archive path a link's text names, or None when the text is over the cap or leaves the archive."""
    if exceeds_link_cap(link):
        return None
    text = link_text(link)
    resolved = posixpath.normpath(posixpath.join(posixpath.dirname(link["name"]), text))
    return None if posixpath.isabs(text) or leaves_destination(resolved) else resolved


def install_upload(members: list[dict]) -> list[str]:
    selected = upload_selection(members)
    files = [member for member in selected if not is_link(member)]
    by_file_name = {file_name(member).lower(): member for member in files}
    copies = {file_name(link): by_file_name[target] for link in selected if is_link(link)
              if (target := upload_link_target(link)) in by_file_name}
    unpack_all(files, copies)
    return sorted([file_name(member) for member in files] + list(copies))


def upload_selection(members: list[dict]) -> list[dict]:
    """Every member of the server binary's folder, then Linux shared libraries elsewhere, first of a file name wins."""
    binaries = [member for member in members if file_name(member).lower() == SERVER_BINARY]
    if not binaries:
        raise ValueError("an upload case needs a server binary member")
    binary_folder = posixpath.dirname(min(binaries, key=lambda member: member["name"].count("/"))["name"])
    in_folder = [member for member in members if posixpath.dirname(member["name"]) == binary_folder]
    libraries = [member for member in members
                 if posixpath.dirname(member["name"]) != binary_folder and LINUX_LIBRARY.search(file_name(member))]
    chosen: dict[str, dict] = {}
    for member in in_folder + libraries:
        chosen.setdefault(file_name(member).lower(), member)
    return list(chosen.values())


def upload_link_target(link: dict) -> str | None:
    return None if exceeds_link_cap(link) else posixpath.basename(link_text(link)).lower()


def unpack_all(files: list[dict], copies: dict[str, dict]) -> None:
    if sum(member["declared_size"] for member in files + list(copies.values())) > number("dlsf.zip.max_total_bytes"):
        raise Refusal(413, "zip_too_large", True)
    for member in files:
        unpack(member)


def unpack(member: dict) -> None:
    produced, declared = member.get("actual_size", member["declared_size"]), member["declared_size"]
    if produced > declared and member["method"] == DEFLATE:
        raise Refusal(413, "zip_too_large", False)
    if produced != declared:
        raise Refusal(400, "bad_zip", False)
    if not member.get("crc_ok", True):
        raise Refusal(400, "zip_crc_mismatch", False)


def link_text(link: dict) -> str:
    """The text a link member produces: its target, preceded by "./" segments up to `link_text_bytes`."""
    target = link["link_to"]
    padding = link.get("link_text_bytes", len(target.encode("utf-8"))) - len(target.encode("utf-8"))
    if padding < 0 or padding % len(LINK_PAD):
        raise ValueError(f"link_text_bytes of {link['name']} must exceed its target by an even count")
    return LINK_PAD * (padding // len(LINK_PAD)) + target


def exceeds_link_cap(link: dict) -> bool:
    cap = number("dlsf.zip.max_link_bytes")
    return link["declared_size"] > cap or len(link_text(link).encode("utf-8")) > cap


def is_link(member: dict) -> bool:
    return member.get("link_to") is not None


def file_name(member: dict) -> str:
    return posixpath.basename(member["name"])


def leaves_destination(name: str) -> bool:
    normal = posixpath.normpath(name)
    return normal == ".." or normal.startswith("../") or posixpath.isabs(name)
