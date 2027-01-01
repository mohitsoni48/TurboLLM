"""The approval policy a generate tool call resolves to (MGCH-C-002, MGCH-C-101).

The generate tools follow the existing tool approval rule and are not in its always-ask set, so "allow for this chat"
(a chat override), "always allow" (a global allow) and the auto-allow setting apply to them as to other tools. The
always-ask set is the existing one, which this feature does not change.

Input: {"tool": name, "global": "ask" | "allow" | "deny" | null, "chat": "allow" | "deny" | null, "auto_allow": bool}.
Output: {"policy": "ask" | "allow" | "deny"}.
"""
ALWAYS_ASK_TOOLS = frozenset({"run_python"})


def evaluate(call: dict) -> dict:
    return {"policy": resolve(call["tool"], call["global"], call["chat"], call["auto_allow"])}


def resolve(tool: str, global_policy: str | None, chat_override: str | None, auto_allow: bool) -> str:
    if global_policy == "deny":
        return "deny"
    if tool in ALWAYS_ASK_TOOLS:
        return "deny" if chat_override == "deny" else "ask"
    if chat_override:
        return chat_override
    if global_policy:
        return "allow" if global_policy == "ask" and auto_allow else global_policy
    return "allow" if auto_allow else "ask"
