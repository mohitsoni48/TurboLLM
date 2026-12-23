"""Normalising of one recorded or replayed answer (Terms "Normalised", RTMD-C-101), used by rtmd_replay_judge.

Input: {"answer": {"status": number, "headers": {name: value}, "body": JSON (optional),
                   "frames": [{"event": name, "id": SSE id or null, "data": JSON} or {"comment": text}] (optional)},
        "environment": {placeholder: text the test daemon chose, such as its own host and port} (optional)}
Output: the answer with every generated value replaced by `<kind:n>`, n counting each kind's distinct values in order
of first appearance (body first, then frames in order, then headers), so the same value always gets the same
placeholder within one answer:
  id       a value under `id`, a key ending in `Id` or `_id` (not `request_id`), or the X-Ext-User-Message-Id header
  time     a value under a key ending in `At` or `_at`, or under `ts` or `timestamp`
  cursor   a value under `cursor`, `nextCursor` or `next_cursor`
  request  a value under `request_id`
null is kept: a missing cursor or ID is part of the answer. An SSE frame's own `id` is its sequence number and is kept.
A generated string of 6 or more characters that also appears inside another string (a share URL, a file name) is
replaced there too, and each environment text is replaced by its placeholder everywhere.
"""
from collections.abc import Callable

ID_HEADER = "x-ext-user-message-id"
TIME_KEYS = {"ts", "timestamp"}
CURSOR_KEYS = {"cursor", "nextCursor", "next_cursor"}
MIN_EMBEDDED_LENGTH = 6


def evaluate(case: dict) -> dict:
    return normalise(case["answer"], case.get("environment", {}))


def normalise(answer: dict, environment: dict) -> dict:
    placeholders = Placeholders()
    normalised = {"status": answer["status"]}
    if "body" in answer:
        normalised["body"] = placeholders.replace_generated(answer["body"])
    if "frames" in answer:
        normalised["frames"] = [replace_in_frame(frame, placeholders) for frame in answer["frames"]]
    normalised["headers"] = {name.lower(): replace_in_header(name, value, placeholders)
                             for name, value in answer.get("headers", {}).items()}
    embedded = placeholders.embedded_texts() + sorted(((raw, name) for name, raw in environment.items()),
                                                      key=lambda pair: -len(pair[0]))
    return map_strings(normalised, lambda text: replace_embedded(text, embedded))


def replace_in_frame(frame: dict, placeholders: "Placeholders") -> dict:
    if "data" not in frame:
        return dict(frame)
    return {**frame, "data": placeholders.replace_generated(frame["data"])}


def replace_in_header(name: str, value: str, placeholders: "Placeholders") -> str:
    return placeholders.placeholder("id", value) if name.lower() == ID_HEADER else value


def generated_kind(key: str) -> str | None:
    if key == "request_id":
        return "request"
    if key == "id" or key.endswith(("Id", "_id")):
        return "id"
    if key.endswith(("At", "_at")) or key in TIME_KEYS:
        return "time"
    if key in CURSOR_KEYS:
        return "cursor"
    return None


class Placeholders:
    def __init__(self):
        self.by_kind: dict[str, dict] = {}

    def placeholder(self, kind: str, raw) -> str:
        seen = self.by_kind.setdefault(kind, {})
        key = (type(raw).__name__, raw)
        if key not in seen:
            seen[key] = f"<{kind}:{len(seen) + 1}>"
        return seen[key]

    def replace_generated(self, value, kind: str | None = None):
        if isinstance(value, dict):
            return {key: self.replace_generated(item, generated_kind(key)) for key, item in value.items()}
        if isinstance(value, list):
            return [self.replace_generated(item, kind) for item in value]
        if kind is None or value is None or isinstance(value, bool):
            return value
        return self.placeholder(kind, value)

    def embedded_texts(self) -> list[tuple[str, str]]:
        """(raw text, placeholder) of generated strings long enough to be found inside other strings, longest first."""
        texts = [(raw, name) for seen in self.by_kind.values() for (type_name, raw), name in seen.items()
                 if type_name == "str" and len(raw) >= MIN_EMBEDDED_LENGTH]
        return sorted(texts, key=lambda pair: -len(pair[0]))


def replace_embedded(text: str, embedded: list[tuple[str, str]]) -> str:
    for raw, name in embedded:
        text = text.replace(raw, name)
    return text


def map_strings(value, replace: Callable[[str], str]):
    if isinstance(value, dict):
        return {key: map_strings(item, replace) for key, item in value.items()}
    if isinstance(value, list):
        return [map_strings(item, replace) for item in value]
    return replace(value) if isinstance(value, str) else value
