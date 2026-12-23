"""Judge of the daemon log captured around one failed side call (RTMD-C-013, RTMD-C-108).

Input: {"lines": every daemon log line written from the reply's end until the next side call has settled,
        "conversationId": the chat's ID, "kind": "title" | "memory", "errorMessage": the failure's message,
        "privateTexts": the question's and the reply's text}
Output: {"verdict": "pass" | "fail", "violations": sorted unique names}:
  no_line        no line names the conversation ID and the call kind
  repeated       more than one line names the conversation ID and the call kind
  missing_error  the line naming them does not carry the error message
  message_text   some captured line contains the question's or the reply's text
The kind is matched as a whole word, so a line about `memory` does not count as one about `title`.
"""
import re


def evaluate(capture: dict) -> dict:
    reporting = [line for line in capture["lines"] if names_call(line, capture["conversationId"], capture["kind"])]
    violations = set()
    if not reporting:
        violations.add("no_line")
    if len(reporting) > 1:
        violations.add("repeated")
    if reporting and capture["errorMessage"] not in reporting[0]:
        violations.add("missing_error")
    if any(text and text in line for line in capture["lines"] for text in capture["privateTexts"]):
        violations.add("message_text")
    return {"verdict": "fail" if violations else "pass", "violations": sorted(violations)}


def names_call(line: str, conversation_id: str, kind: str) -> bool:
    return conversation_id in line and re.search(rf"\b{re.escape(kind)}\b", line) is not None
