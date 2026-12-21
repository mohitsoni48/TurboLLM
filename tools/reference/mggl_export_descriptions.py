"""Media descriptions in an exported chat file (MGGL-C-031, MGGL-C-032, MGGL-C-105).

Text-only form: the existing snapshot with `files_included` false; a message with generated items gains a `media`
list of descriptions (type, mode, prompt, created time, and `deleted` when deleted), and no bytes, sizes or hashes.
With-media form: `files_included` is "generated_media", and each description of an item that is not deleted names its
archive entry (under `media/`, extension from the content type), byte size and content hash. A message without items
gets no `media` field, so a chat without generated media exports exactly as before. Only shown-branch messages are
in the snapshot, so an item referenced only on a hidden branch has neither entry nor description; a shared item
(one whose origin message is in another chat, as for a fork) is described and written like any other.

Input: {"form": "text" | "media", "messages": [{"id", "shown_branch": bool, "items": [{"type", "mode", "prompt",
        "created", "deleted", "bytes", "content_type", "sha256", "origin_chat": "this" | "other"}]}]}.
Output: {"files_included", "messages": [{"id", "media": [description]} or {"id"}] for shown-branch messages,
         "entries": number of media entries written}.
The entry name is reported as its folder and extension only; its numbering is the implementation's, and the
flows check that entry names are unique.
"""
from mggl_download_name import EXTENSION

DESCRIBED = ("type", "mode", "prompt", "created")


def evaluate(request: dict) -> dict:
    is_media_form = request["form"] == "media"
    shown = [message for message in request["messages"] if message["shown_branch"]]
    messages = [exported_message(message, is_media_form) for message in shown]
    return {"files_included": "generated_media" if is_media_form else False, "messages": messages,
            "entries": sum(1 for message in messages for item in message.get("media", []) if "entry" in item)}


def exported_message(message: dict, is_media_form: bool) -> dict:
    if not message["items"]:
        return {"id": message["id"]}
    return {"id": message["id"], "media": [description(item, is_media_form) for item in message["items"]]}


def description(item: dict, is_media_form: bool) -> dict:
    described = {field: item[field] for field in DESCRIBED}
    if item["deleted"]:
        return {**described, "deleted": True}
    if not is_media_form:
        return described
    return {**described, "entry": f"media/<n>.{EXTENSION[item['content_type']]}", "bytes": item["bytes"],
            "sha256": item["sha256"]}
