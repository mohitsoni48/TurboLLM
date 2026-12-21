"""The delete confirmation of MGGL-C-008 and MGGL-C-107: which strings it shows for the selection.

The one-item body counts the item's referencing chats: one names that chat (`string:mggl.delete.body_one`), more
than one gives the count (`string:mggl.delete.body_count`), none (an API-made item, or a forwarded item as seen on
the media host) gives `string:mggl.delete.body_no_chat`. The title's `{type}` word is `string:mggl.type.image` or
`string:mggl.type.video`, from the item's record type.

Input: {"selected": [{"id", "type": "image" | "video", "referencing_chats": [titles of the chats whose messages
        reference the item]}]}.
Output: {"dialog": bool, "title": string key, "title_params", "body": string key, "body_params"}; no dialog for an
empty selection.
"""


def evaluate(request: dict) -> dict:
    selected = request["selected"]
    if not selected:
        return {"dialog": False}
    if len(selected) == 1:
        item = selected[0]
        return {"dialog": True, "title": "mggl.delete.title_one",
                "title_params": {"type_key": f"mggl.type.{item['type']}"}, **one_item_body(item["referencing_chats"])}
    return {"dialog": True, "title": "mggl.delete.title_many", "title_params": {"count": len(selected)},
            "body": "mggl.delete.body_many", "body_params": {}}


def one_item_body(chat_titles: list) -> dict:
    if not chat_titles:
        return {"body": "mggl.delete.body_no_chat", "body_params": {}}
    if len(chat_titles) == 1:
        return {"body": "mggl.delete.body_one", "body_params": {"chat": chat_titles[0]}}
    return {"body": "mggl.delete.body_count", "body_params": {"count": len(chat_titles)}}
