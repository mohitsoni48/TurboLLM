"""How the next turn's engine request holds a past reply that ended with no answer (CHEF-C-098.12, CHEF-C-098.13).

Input:
    {"content": the reply's stored content (empty for a reply with no answer),
     "reasoning": the reply's stored reasoning,
     "preserve_thinking": the chat's preserve-thinking setting (a new chat's default is on)}
Output:
    {"sent_content": the assistant message content the next request holds for that reply,
     "visible_text": that content with every <think>...</think> block removed and trimmed,
     "holds_notice": whether any sentence of string:chef.reply.empty appears in it}

Today's history builder sends the stored content alone with preserve-thinking off, and with it on folds non-blank
reasoning ahead of the content as "<think>\\n{reasoning}\\n</think>\\n\\n{content}". The notice is never stored, so it
is never sent.
"""
import re

from chef_spec_tables import feature_string

THINK_BLOCK = re.compile(r"<think>[\s\S]*?</think>", re.IGNORECASE)
SENTENCE_END = re.compile(r"(?<=\.)\s+")


def evaluate(case: dict) -> dict:
    sent = sent_content(case["content"], case["reasoning"], case["preserve_thinking"])
    return {
        "sent_content": sent,
        "visible_text": THINK_BLOCK.sub("", sent).strip(),
        "holds_notice": holds_notice_sentence(sent),
    }


def sent_content(content: str, reasoning: str, preserve_thinking: bool) -> str:
    if preserve_thinking and reasoning.strip():
        return f"<think>\n{reasoning}\n</think>\n\n{content}"
    return content


def holds_notice_sentence(text: str) -> bool:
    sentences = SENTENCE_END.split(feature_string("chef.reply.empty"))
    return any(sentence and sentence in text for sentence in sentences)
