"""The suggestion list the composer shows when the user types `/` in an empty composer (MGCH-C-011, MGCH-C-107).

The two commands come first, then every skill in the order the skill list gives them, leaving out skills whose ID is
`image` or `video` (MGCH-C-018).
Input: {"skill_ids": IDs of the skills the chat can turn on, in list order}.
Output: {"entries": the entries as shown, each `/<id>`}.
"""
COMMANDS = ("image", "video")


def evaluate(composer: dict) -> dict:
    skills = [f"/{skill_id}" for skill_id in composer["skill_ids"] if skill_id not in COMMANDS]
    return {"entries": [f"/{command}" for command in COMMANDS] + skills}
