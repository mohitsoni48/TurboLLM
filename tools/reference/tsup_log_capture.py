"""TSUP-C-034.1, TSUP-C-034.2 and TSUP-C-034.4: what one daemon log capture holds and passes through.

Input: {"writes": [{"via": "console", "method": "log" | "info" | "debug" | "warn" | "error", "args": [str | int]}
                   | {"via": "stream", "stream": "stdout" | "stderr", "chunk": str}]} in write order.
A console call writes its arguments joined by one space plus a line end to stdout (log, info, debug) or stderr
(warn, error), as the runtime's console does. Each console call and each direct write is one line and yields one
entry, its text without the line end. A blank line or a chunk holding more than one line is outside TSUP-C-034 and
is refused rather than guessed.
Output: {"entries": [{"stream", "text"}], "passed_through": [{"stream", "chunk"}]}, both in write order.
"""

CONSOLE_STREAM = {"log": "stdout", "info": "stdout", "debug": "stdout", "warn": "stderr", "error": "stderr"}


def evaluate(request: dict) -> dict:
    written = [as_stream_write(write) for write in request["writes"]]
    return {"entries": [{"stream": stream, "text": one_line(chunk)} for stream, chunk in written],
            "passed_through": [{"stream": stream, "chunk": chunk} for stream, chunk in written]}


def as_stream_write(write: dict) -> tuple[str, str]:
    if write["via"] == "console":
        return CONSOLE_STREAM[write["method"]], " ".join(str(arg) for arg in write["args"]) + "\n"
    return write["stream"], write["chunk"]


def one_line(chunk: str) -> str:
    text = chunk[:-1] if chunk.endswith("\n") else chunk
    if not text.strip() or "\n" in text:
        raise ValueError(f"not one non-blank line: {chunk!r}")
    return text
