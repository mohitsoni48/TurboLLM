"""One-step claims (CHEF-C-050 to CHEF-C-053, CHEF-C-105): the chat slot and the forced-send registry.

Chat slot ("slot" ops, per chat): `claim` by a turn, a forced Regenerate or edit in its submit window
(`forced_submit`, CHEF-C-054) or a compaction takes a free slot, or answers the current holder and leaves it in place;
`release` frees it (a forced submit releases it when its run starts or it is refused). A refused claim answers
`generation_in_flight`, or `compaction_in_progress` while a compaction holds the slot. `read` is the regenerate route
that only deactivates the last reply: it answers `idle` or the same refusal and never takes the slot.

Forced-send registry ("send" ops, per request key, per daemon): `claim` answers `replay` when the key has a stored
reply, `waits` while another send with the key is under way, else `runs` (a fresh send). `end` closes the running
send as `stored` or `refused`; each waiter then claims again in arrival order, so at most one fresh send per key runs.
`restart` forgets the registry (a new daemon) and keeps stored replies. Each daemon has its own registry.

Input: {"ops": [{"op": "slot_claim", "chat", "who", "kind": "turn" | "forced_submit" | "compaction"} |
        {"op": "slot_release", "chat"} | {"op": "slot_read", "chat", "who"} |
        {"op": "send_claim", "key", "who", "daemon"?} | {"op": "send_end", "who", "outcome": "stored" | "refused"} |
        {"op": "restart"}]}.
Output: {"answers": [[who, answer]] in the order they are given, "fresh_sends": count of `runs`,
"stored_replies": count of stored replies per daemon and key}.
"""

SLOT_KINDS = {"turn", "forced_submit", "compaction"}


def evaluate(case: dict) -> dict:
    claims = Claims()
    for op in case["ops"]:
        getattr(claims, op["op"])(op)
    return {"answers": claims.answers, "fresh_sends": claims.fresh_sends, "stored_replies": claims.stored_replies()}


class Claims:
    def __init__(self):
        self.slots: dict[str, tuple[str, str]] = {}
        self.running: dict[tuple, str] = {}
        self.running_key: dict[str, tuple] = {}
        self.waiting: dict[tuple, list[str]] = {}
        self.stored: dict[tuple, int] = {}
        self.answers: list[list[str]] = []
        self.fresh_sends = 0

    def slot_claim(self, op: dict) -> None:
        if op["kind"] not in SLOT_KINDS:
            raise ValueError(f"unknown slot kind {op['kind']!r}")
        holder = self.slots.get(op["chat"])
        if holder is None:
            self.slots[op["chat"]] = (op["who"], op["kind"])
            self.answers.append([op["who"], "taken"])
            return
        self.answers.append([op["who"], self.refusal(holder)])

    @staticmethod
    def refusal(holder: tuple[str, str]) -> str:
        code = "compaction_in_progress" if holder[1] == "compaction" else "generation_in_flight"
        return f"refused {code}, held by {holder[0]}"

    def slot_read(self, op: dict) -> None:
        holder = self.slots.get(op["chat"])
        self.answers.append([op["who"], "idle" if holder is None else self.refusal(holder)])

    def slot_release(self, op: dict) -> None:
        self.slots.pop(op["chat"], None)

    def send_claim(self, op: dict) -> None:
        self.claim((op.get("daemon", "D"), op["key"]), op["who"])

    def claim(self, key: tuple, who: str) -> None:
        if self.stored.get(key):
            self.answers.append([who, "replay"])
        elif key in self.running:
            self.waiting.setdefault(key, []).append(who)
            self.answers.append([who, "waits"])
        else:
            self.running[key] = who
            self.running_key[who] = key
            self.fresh_sends += 1
            self.answers.append([who, "runs"])

    def send_end(self, op: dict) -> None:
        key = self.running_key.pop(op["who"])
        del self.running[key]
        if op["outcome"] == "stored":
            self.stored[key] = self.stored.get(key, 0) + 1
        for waiter in self.waiting.pop(key, []):
            self.claim(key, waiter)

    def restart(self, op: dict) -> None:
        self.running.clear()
        self.running_key.clear()
        self.waiting.clear()

    def stored_replies(self) -> dict[str, int]:
        return {f"{daemon}/{key}": count for (daemon, key), count in sorted(self.stored.items())}
