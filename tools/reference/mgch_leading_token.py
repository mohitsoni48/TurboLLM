"""What a sent message's leading `/<token>` and its `@<id>` mentions turn on, given the skills that exist
(MGCH-C-010, MGCH-C-018, MGCH-C-103, MGCH-C-107).

`/image` and `/video` are the generation commands whatever skills exist, and turn on no skill; any other leading
`/<skill-id>` keeps the existing behaviour (that skill is turned on and the token is stripped); `@<skill-id>` anywhere
in a message for the model turns that skill on and stays in the text, also for a skill whose ID is `image` or `video`.
Input: {"text": the message as typed, "skill_ids": IDs of the skills that exist}.
Output: {"command": "image" | "video" | null, "skills_turned_on": [IDs in the order found], "text": the text kept}.
"""
import re

COMMANDS = ("image", "video")
LEADING_SLASH = re.compile(r"^/([a-z0-9-]+)(?:\s+([\s\S]*))?$")
MENTION = re.compile(r"(?:^|\s)@([a-z0-9-]+)(?=$|[\s.,;:!?)\]]|['’])", re.IGNORECASE)


def evaluate(message: dict) -> dict:
    text, skill_ids = message["text"], message["skill_ids"]
    leading = LEADING_SLASH.match(text)
    if leading and leading.group(1) in COMMANDS:
        return {"command": leading.group(1), "skills_turned_on": [], "text": text}
    if leading and leading.group(1) in skill_ids:
        rest = (leading.group(2) or "").strip()
        return {"command": None, "skills_turned_on": unique([leading.group(1), *mentioned(rest, skill_ids)]), "text": rest}
    return {"command": None, "skills_turned_on": mentioned(text, skill_ids), "text": text}


def mentioned(text: str, skill_ids: list[str]) -> list[str]:
    return unique(found.lower() for found in MENTION.findall(text) if found.lower() in skill_ids)


def unique(ids) -> list[str]:
    return list(dict.fromkeys(ids))
