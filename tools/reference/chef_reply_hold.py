"""The reply parser's release of streamed text (CHEF-C-030, CHEF-C-031, CHEF-C-032, CHEF-C-103, CHEF-C-112).

Phases: opening (looks for a reasoning opener), reasoning (looks for its closer), after_closer (a channel reply after
its closer, looks for the final marker), content (looks for nothing). In the opening and reasoning phases a read
releases everything except the longest end of the unread text that is a proper prefix of a tag of that phase. The
opening window closes once more characters than the longest opener's length minus one were received without an
opener; the text is then content. After the channel closer (CHEF-C-112) whitespace directly following the closer is
dropped, the first whole final marker is removed wherever it comes, only an end that could start the marker is held,
and every other character is content; a later marker is content. The base commit's after-closer phase is kept as
`BaseReplyParser`: the marker is skipped when the text starts with it, held while the text is a proper prefix of it,
and otherwise skipped wherever it is found, the text before it dropped (all of it if absent). The end of the stream
releases what is held, as does a mid-stream release (a tool call begins), after which the text is content.

Input: {"chunks": [text | {"release_held": true}]} or {"text": text, "split": "whole" | characters per chunk},
       plus "tags": [{"open", "close", "final"?}] (default: the parser's own), "show_reads": bool and
       "compare_base": bool.
Output: {"reasoning": joined reasoning, "content": joined content}, plus with show_reads "reads": one list per chunk
of [kind, text] releases (adjacent releases of one kind joined) and "end": the releases at the end of the stream; with
compare_base "base": the base commit parser's {"reasoning", "content"} for the same chunks, and
"content_must_equal": whether CHEF-C-030.7 requires the content to equal the base's (the output has no channel closer,
or its closer is followed directly by the whole final marker or by nothing).
"""
THINK = {"open": "<think>", "close": "</think>"}
CHANNEL = {"open": "<|channel|>analysis<|message|>", "close": "<|end|>",
           "final": "<|start|>assistant<|channel|>final<|message|>"}


def evaluate(case: dict) -> dict:
    tags = case.get("tags", [THINK, CHANNEL])
    chunks = chunks_of(case)
    reads, end = parse(ReplyParser(tags), chunks)
    result = released_text(reads + [end])
    if case.get("show_reads"):
        result.update(reads=reads, end=end)
    if case.get("compare_base"):
        base_reads, base_end = parse(BaseReplyParser(tags), chunks)
        result.update(base=released_text(base_reads + [base_end]),
                      content_must_equal=is_closer_followed_by_marker_or_nothing("".join(chunks), tags))
    return result


def chunks_of(case: dict) -> list:
    if "chunks" in case:
        return case["chunks"]
    text, split = case["text"], case["split"]
    if split == "whole":
        return [text]
    return [text[at:at + split] for at in range(0, len(text), split)]


def parse(parser: "ReplyParser", chunks: list) -> tuple[list, list]:
    reads = [parser.release_held() if isinstance(chunk, dict) else parser.read(chunk) for chunk in chunks]
    return reads, parser.end()


def released_text(reads: list) -> dict:
    released = [release for read in reads for release in read]
    return {"reasoning": joined(released, "reasoning"), "content": joined(released, "content")}


def is_closer_followed_by_marker_or_nothing(text: str, tags: list) -> bool:
    for tag in tags:
        if not tag.get("final") or tag["open"] not in text:
            continue
        closer_at = text.find(tag["close"], text.index(tag["open"]) + len(tag["open"]))
        if closer_at < 0:
            continue
        rest = text[closer_at + len(tag["close"]):]
        return rest == "" or rest.startswith(tag["final"])
    return True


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
        self.is_dropping_space = False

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
        return {"opening": self.opening, "reasoning": self.reasoning, "after_closer": self.after_closer,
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
        self.phase = "after_closer" if self.tag.get("final") else "content"
        self.is_dropping_space = self.phase == "after_closer"
        return True

    def after_closer(self, out: "Releases") -> bool:
        if self.is_dropping_space:
            self.unread = self.unread.lstrip()
            if not self.unread:
                return False
            self.is_dropping_space = False
        marker = self.tag["final"]
        at = self.unread.find(marker)
        if at < 0:
            return self.release_unless_tag_start(out, "content", [marker])
        out.add("content", self.unread[:at])
        self.unread = self.unread[at + len(marker):]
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


class BaseReplyParser(ReplyParser):
    """The parser of the base commit, which differs only after the channel closer (CHEF-C-030.7)."""

    def after_closer(self, out: "Releases") -> bool:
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
