"""Whether a generate call's `input_image` reference resolves (MGCH-C-006, MGCH-C-101, MGCH-C-111).

A reference resolves only to an image attached in this chat, an image generated in it, or an image copied into it by
fork or edit as a media reference, that is not deleted.
Input: {"chat": the calling chat, "reference": null for a name that resolves to nothing, else
{"source": "attachment" | "generated" | "copied", "chat": the chat the item belongs to, "media_type": "image" |
"video", "deleted": bool}}.
Output: {"accepted": true} or {"accepted": false, "category": "invalid_input", "field": "input_image"}.
"""
IN_CHAT_SOURCES = {"attachment", "generated", "copied"}
REFUSED = {"accepted": False, "category": "invalid_input", "field": "input_image"}


def evaluate(call: dict) -> dict:
    return {"accepted": True} if resolves(call["chat"], call["reference"]) else dict(REFUSED)


def resolves(chat: str, reference: dict | None) -> bool:
    return (reference is not None
            and reference["source"] in IN_CHAT_SOURCES
            and reference["chat"] == chat
            and reference["media_type"] == "image"
            and not reference["deleted"])
