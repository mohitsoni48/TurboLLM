"""Submission field rules of MGEN-C-011 and MGEN-C-103: every offending field is named, together.

Input: mode, prompt, negative_prompt, input_image (null or the image's sniffed content type, byte size,
width and height), length_s, steps, seed. A text field may be given as {"repeat": text, "times": n}.
Output: {"accepted": true}, or {"accepted": false, "category": "invalid_input", "fields": [sorted names]}.
"""
from mgen_spec_tables import number, number_range, word_list

IMAGE_MODES = {"image_to_image", "image_to_video"}
VIDEO_MODES = {"text_to_video", "image_to_video"}
INPUT_TYPE_NAMES = {"PNG": "image/png", "JPEG": "image/jpeg", "WebP": "image/webp"}


def evaluate(submission: dict) -> dict:
    offending = sorted(field for field, is_valid in field_verdicts(submission).items() if not is_valid)
    if offending:
        return {"accepted": False, "category": "invalid_input", "fields": offending}
    return {"accepted": True}


def field_verdicts(submission: dict) -> dict[str, bool]:
    mode = submission["mode"]
    verdicts = {
        "prompt": is_prompt_valid(text_of(submission.get("prompt")), may_be_empty=False),
        "negative_prompt": is_prompt_valid(text_of(submission.get("negative_prompt")), may_be_empty=True),
        "input_image": is_input_image_valid(submission.get("input_image"), needs_image=mode in IMAGE_MODES),
        "steps": is_within(submission.get("steps"), number_range("mgen.steps.range")),
        "seed": is_within(submission.get("seed"), number_range("mgen.seed.range")),
    }
    if mode in VIDEO_MODES:
        verdicts["length"] = is_within(submission.get("length_s"), number_range("mgen.video.length_s"))
    return verdicts


def text_of(value) -> str:
    if isinstance(value, dict):
        return value["repeat"] * value["times"]
    return value or ""


def is_prompt_valid(text: str, may_be_empty: bool) -> bool:
    return (may_be_empty or len(text) > 0) and len(text) <= number("mgen.prompt.max_chars")


def is_input_image_valid(image, needs_image: bool) -> bool:
    if image is None:
        return not needs_image
    if not needs_image:
        return False
    accepted_types = {INPUT_TYPE_NAMES[name] for name in word_list("mgen.input.types")}
    longest_side = max(image["width"], image["height"])
    return (image["content_type"] in accepted_types
            and image["bytes"] <= number("mgen.input.max_bytes")
            and longest_side <= number("mgen.input.max_side"))


def is_within(value, bounds: tuple[int, int]) -> bool:
    if value is None:
        return True
    low, high = bounds
    return low <= value <= high
