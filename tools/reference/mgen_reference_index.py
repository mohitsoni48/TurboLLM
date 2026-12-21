"""Last-reference lifetime of media items and unfinished jobs (MGEN-C-053, MGEN-C-056, MGEN-C-057, MGEN-C-108).

A media item made for a chat message lives while any message references it: its origin message or a copy made by
fork or edit, in any chat, on any branch or version. An unfinished job lives while any message references its job ID.
On a forwarding device the same rule runs over the device's own messages, and a `deleted` item is the delete the
device forwards to the media host (MGEN-C-107).

Input: {"items": [{"id", "origin": "chat" | "api"}],
        "jobs": [job IDs that have not ended],
        "messages": [{"chat", "message", "shown": bool, "refs": [item or job IDs]}],
        "ops": [{"op": "delete_chat", "chat"} | {"op": "delete_message", "chat", "message"}
                | {"op": "retention_sweep", "chats": [...]}]}.
Output: {"deleted": item IDs in the order their `media.deleted` notices go out, sorted within one operation,
         "cancelled": job IDs cancelled as by MGEN-C-043, in the same order,
         "listed": item IDs of an unfiltered listing, each once, sorted,
         "running": unfinished job IDs still referenced, sorted,
         "by_chat": {chat: item IDs of the listing filtered by that referencing chat, sorted}}.
Only items whose origin is a chat message follow message deletes; an API request's items do not.
"""


def evaluate(store: dict) -> dict:
    index = ReferenceIndex(store)
    for operation in store["ops"]:
        index.apply(operation)
    return index.outcome()


class ReferenceIndex:
    def __init__(self, store: dict):
        self.message_items = {item["id"] for item in store["items"] if item["origin"] == "chat"}
        self.listed = {item["id"] for item in store["items"]}
        self.running = set(store["jobs"])
        self.messages = [dict(message) for message in store["messages"]]
        self.deleted: list[str] = []
        self.cancelled: list[str] = []

    def apply(self, operation: dict) -> None:
        before = self.referenced()
        self.messages = [message for message in self.messages if not removes(operation, message)]
        lost = before - self.referenced()
        self.release_items(sorted(lost & self.message_items & self.listed))
        self.cancel_jobs(sorted(lost & self.running))

    def referenced(self) -> set[str]:
        return {ref for message in self.messages for ref in message["refs"]}

    def release_items(self, items: list[str]) -> None:
        self.listed -= set(items)
        self.deleted += items

    def cancel_jobs(self, jobs: list[str]) -> None:
        self.running -= set(jobs)
        self.cancelled += jobs

    def outcome(self) -> dict:
        return {
            "deleted": self.deleted,
            "cancelled": self.cancelled,
            "listed": sorted(self.listed),
            "running": sorted(self.running),
            "by_chat": {chat: self.items_referenced_by(chat) for chat in sorted({m["chat"] for m in self.messages})},
        }

    def items_referenced_by(self, chat: str) -> list[str]:
        refs = {ref for message in self.messages if message["chat"] == chat for ref in message["refs"]}
        return sorted(refs & self.listed)


def removes(operation: dict, message: dict) -> bool:
    if operation["op"] == "delete_chat":
        return message["chat"] == operation["chat"]
    if operation["op"] == "retention_sweep":
        return message["chat"] in operation["chats"]
    return message["chat"] == operation["chat"] and message["message"] == operation["message"]
