"""The usage figures stored and shown for a chat reply (CHEF-C-099, CHEF-C-116).

Input:
    {"rounds": [{"usage": {"prompt_tokens", "completion_tokens", "cached_tokens"},
                 "timings": {"prompt_n", "predicted_n", "predicted_per_second", "prompt_per_second"} or null,
                 "duration_ms"}],
     "extra_pass": the same shape, or null when no extra pass ran}
Output:
    {"prompt_tokens", "generated_tokens", "cached_tokens", "generation_tps", "prompt_tps", "context_used",
     "total_ms_at_least", "shown": "<prompt>+<generated> tokens"}

The figures are the last round's, by today's rules: with timings, generated tokens and speeds come from the timings,
prompt tokens from the usage (or the timings' prompt count when the usage has none) and cached tokens from the usage
(or the prompt not processed); with no timings, from the usage alone. The extra pass's figures never replace them;
the total time covers every round and the extra pass.
"""


def evaluate(case: dict) -> dict:
    kept = case["rounds"][-1]
    figures = round_figures(kept)
    passes = case["rounds"] + ([case["extra_pass"]] if case["extra_pass"] else [])
    figures["total_ms_at_least"] = sum(one["duration_ms"] for one in passes)
    figures["shown"] = f"{figures['prompt_tokens']}+{figures['generated_tokens']} tokens"
    return figures


def round_figures(one_round: dict) -> dict:
    usage, timings = one_round["usage"], one_round["timings"]
    if timings and timings.get("prompt_n"):
        processed = timings["prompt_n"]
        prompt = usage.get("prompt_tokens") or processed
        cached = usage.get("cached_tokens")
        figures = {
            "prompt_tokens": prompt,
            "generated_tokens": timings["predicted_n"],
            "cached_tokens": cached if cached is not None else max(0, prompt - processed),
            "generation_tps": timings["predicted_per_second"],
            "prompt_tps": timings["prompt_per_second"],
        }
    else:
        figures = {
            "prompt_tokens": usage.get("prompt_tokens", 0),
            "generated_tokens": usage.get("completion_tokens", 0),
            "cached_tokens": usage.get("cached_tokens", 0),
            "generation_tps": None,
            "prompt_tps": None,
        }
    figures["context_used"] = (usage.get("prompt_tokens") or 0) + (usage.get("completion_tokens") or 0)
    return figures
