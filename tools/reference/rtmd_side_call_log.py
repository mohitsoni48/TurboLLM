"""Judge of the daemon log captured around one failed call (RTMD-C-013, RTMD-C-108): a title or memory side call,
or a direct title call a Code session or agent run makes.

Input: {"lines": every daemon log line written from the reply's end until the call (and the next side call) settled,
        "conversationId": the chat's ID, "kind": "title" | "memory",
        "errorMessage": the failure's message, or absent when the criterion names only a status,
        "status": the engine's non-2xx status when the failure is a refused engine answer, else absent,
        "privateTexts": the question's and the reply's text}
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  no_line         no line names the conversation ID and the call kind
  repeated        more than one line names the conversation ID and the call kind
  missing_error   the line naming them does not carry the error message
  missing_status  the line naming them does not name the status as a number of its own (digits of the
                  conversation ID do not count)
  message_text    some captured line contains the question's or the reply's text
The kind is matched as a whole word, so a line about `memory` does not count as one about `title`.
"""
import re


def evaluate(capture: dict) -> dict:
    conversation_id = capture["conversationId"]
    reporting = [line for line in capture["lines"] if names_call(line, conversation_id, capture["kind"])]
    violations = set()
    if not reporting:
        violations.add("no_line")
    if len(reporting) > 1:
        violations.add("repeated")
    if reporting:
        violations |= detail_violations(reporting[0], capture)
    if any(text and text in line for line in capture["lines"] for text in capture["privateTexts"]):
        violations.add("message_text")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def names_call(line: str, conversation_id: str, kind: str) -> bool:
    return conversation_id in line and re.search(rf"\b{re.escape(kind)}\b", line) is not None


def detail_violations(line: str, capture: dict) -> set[str]:
    found = set()
    error_message = capture.get("errorMessage")
    if error_message is not None and error_message not in line:
        found.add("missing_error")
    status = capture.get("status")
    if status is not None and not names_status(line.replace(capture["conversationId"], ""), status):
        found.add("missing_status")
    return found


def names_status(line: str, status: int) -> bool:
    return re.search(rf"(?<!\d){status}(?!\d)", line) is not None
