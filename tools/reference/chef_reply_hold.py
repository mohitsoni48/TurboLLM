"""The reply parser's release of streamed text (CHEF-C-030, CHEF-C-031, CHEF-C-103).

Phases: opening (looks for a reasoning opener), reasoning (looks for its closer), final (looks for the channel final
marker), content (looks for nothing). In the opening and reasoning phases a read releases everything except the
longest end of the unread text that is a proper prefix of a tag of that phase. The opening window closes once more
characters than the longest opener's length minus one were received without an opener; the text is then content. The
final phase is as on the base commit: the marker is skipped when the text starts with it, held while the text is a
proper prefix of it, and otherwise skipped wherever it is found, the text before it dropped (all of it if absent).
The end of the stream releases what is held, as does a mid-stream release (a tool call begins), after which the text
is content.

Input: {"chunks": [text | {"release_held": true}], "tags": [{"open", "close", "final"?}] (default: the parser's own),
        "show_reads": bool}.
Output: {"reasoning": joined reasoning, "content": joined content}, plus with show_reads "reads": one list per chunk
of [kind, text] releases (adjacent releases of one kind joined) and "end": the releases at the end of the stream.
"""
THINK = {"open": "<think>", "close": "</think>"}
CHANNEL = {"open": "<|channel|>analysis<|message|>", "close": "<|end|>",
           "final": "<|start|>assistant<|channel|>final<|message|>"}


def evaluate(case: dict) -> dict:
    parser = ReplyParser(case.get("tags", [THINK, CHANNEL]))
    reads = [parser.release_held() if isinstance(chunk, dict) else parser.read(chunk) for chunk in case["chunks"]]
    end = parser.end()
    released = [release for read in reads + [end] for release in read]
    result = {"reasoning": joined(released, "reasoning"), "content": joined(released, "content")}
    if case.get("show_reads"):
        result.update(reads=reads, end=end)
    return result


def joined(released: list, kind: str) -> str:
    return "".join(text for release_kind, text in released if release_kind == kind)


class ReplyParser:
    def __init__(self, tags: list):
        self.tags = tags
        self.window = max(len(tag["open"]) for tag in tags) - 1
        self.phase = "opening"
        self.tag = None
        self.unread = ""
        self.received = 0

    def read(self, chunk: str) -> list:
        self.unread += chunk
        if self.phase == "opening":
            self.received += len(chunk)
        out = Releases()
        while self.unread and self.step(out):
            pass
        return out.items

    def release_held(self) -> list:
        held = self.end()
        if self.phase == "opening":
            self.phase = "content"
        return held

    def end(self) -> list:
        out = Releases()
        out.add("reasoning" if self.phase == "reasoning" else "content", self.unread)
        self.unread = ""
        return out.items

    def step(self, out: "Releases") -> bool:
        """One step of the current phase; False when the rest must wait for the next chunk."""
        return {"opening": self.opening, "reasoning": self.reasoning, "final": self.final,
                "content": self.content}[self.phase](out)

    def opening(self, out: "Releases") -> bool:
        found = earliest_opener(self.unread, self.tags)
        if found:
            at, tag = found
            out.add("content", self.unread[:at])
            self.unread = self.unread[at + len(tag["open"]):]
            self.phase, self.tag = "reasoning", tag
            return True
        if self.received > self.window:
            self.phase = "content"
            return True
        return self.release_unless_tag_start(out, "content", [tag["open"] for tag in self.tags])

    def reasoning(self, out: "Releases") -> bool:
        close = self.tag["close"]
        at = self.unread.find(close)
        if at < 0:
            return self.release_unless_tag_start(out, "reasoning", [close])
        out.add("reasoning", self.unread[:at])
        self.unread = self.unread[at + len(close):]
        self.phase = "final" if self.tag.get("final") else "content"
        return True

    def final(self, out: "Releases") -> bool:
        marker = self.tag["final"]
        if self.unread.startswith(marker):
            self.unread = self.unread[len(marker):]
        elif marker.startswith(self.unread):
            return False
        else:
            at = self.unread.find(marker)
            self.unread = self.unread[at + len(marker):] if at >= 0 else ""
        self.phase = "content"
        return True

    def content(self, out: "Releases") -> bool:
        out.add("content", self.unread)
        self.unread = ""
        return False

    def release_unless_tag_start(self, out: "Releases", kind: str, tags: list) -> bool:
        held = longest_tag_start(self.unread, tags)
        out.add(kind, self.unread[:len(self.unread) - held])
        self.unread = self.unread[len(self.unread) - held:]
        return False


def earliest_opener(text: str, tags: list):
    found = [(text.find(tag["open"]), order, tag) for order, tag in enumerate(tags) if tag["open"] in text]
    if not found:
        return None
    at, _, tag = min(found, key=lambda entry: (entry[0], entry[1]))
    return at, tag


def longest_tag_start(text: str, tags: list) -> int:
    """The length of the longest end of `text` that is a proper prefix of one of `tags`."""
    longest = 0
    for tag in tags:
        for length in range(1, min(len(tag), len(text) + 1)):
            if text.endswith(tag[:length]):
                longest = max(longest, length)
    return longest


class Releases:
    def __init__(self):
        self.items = []

    def add(self, kind: str, text: str) -> None:
        if not text:
            return
        if self.items and self.items[-1][0] == kind:
            self.items[-1] = [kind, self.items[-1][1] + text]
        else:
            self.items.append([kind, text])
