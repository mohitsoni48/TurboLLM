"""The reply length one daemon request asks the engine for (CHEF-C-096, CHEF-C-097, CHEF-C-114).

The engine flags come from the daemon's engine table: short_default is true for the text and vision engine kinds of
the Apple-silicon machine-learning framework (CHEF-C-114); an attached image adds nothing to the prompt estimate.

Input:
    {"request": "chat_turn" | "title" | "compaction" | "memory" | "routine" | "extension" | "distiller" | ...,
     "engine": {"short_default": bool, "linked_host": bool},
     "settings_max": Settings Max response tokens (0 means unlimited),
     "chat_max": the chat's own max tokens, or null when the chat sets none,
     "context_window": the chat model's context window as the context meter shows it,
     "prompt_estimate": the daemon's estimate of this request's prompt tokens}
Output:
    {"rule": "explicit" | "context" | "today", "max_tokens": the asked length, or null when none is asked}

"explicit": a user length applies, the chat's value capped by a non-zero Settings value, or the Settings value alone.
"context": a chat conversation turn on a local short-default engine with no user length: the context window minus the
prompt estimate, raised to value:chef.reply.min_tokens and then lowered to value:chef.reply.max_tokens. The ceiling
never applies to a user length (CHEF-C-096.5).
"today": every other request keeps the request it sends before the change; for a chat turn with no user length that
is no length at all, and for any other caller the reference states only that it is unchanged (max_tokens null).
"""
from chef_spec_tables import number

CHAT_TURN = "chat_turn"


def evaluate(case: dict) -> dict:
    if case["request"] != CHAT_TURN:
        return {"rule": "today", "max_tokens": None}
    explicit = user_reply_length(case["chat_max"], case["settings_max"])
    if explicit is not None:
        return {"rule": "explicit", "max_tokens": explicit}
    if takes_context_length(case["engine"]):
        return {"rule": "context", "max_tokens": context_reply_length(case["context_window"], case["prompt_estimate"])}
    return {"rule": "today", "max_tokens": None}


def user_reply_length(chat_max, settings_max: int):
    """Today's clamp: a non-positive Settings value is unlimited, a non-positive chat value is no chat value."""
    chat_value = chat_max if chat_max is not None and chat_max > 0 else None
    if settings_max <= 0:
        return chat_value
    if chat_value is None:
        return settings_max
    return min(chat_value, settings_max)


def takes_context_length(engine: dict) -> bool:
    return engine["short_default"] and not engine["linked_host"]


def context_reply_length(context_window: int, prompt_estimate: int) -> int:
    at_least_floor = max(context_window - prompt_estimate, number("chef.reply.min_tokens"))
    return min(at_least_floor, number("chef.reply.max_tokens"))
