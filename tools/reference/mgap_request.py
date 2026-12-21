"""Parsing and field mapping of one media API request (MGAP-C-102, MGAP-C-107, MGAP-C-109 key rule).

Input: {"endpoint": "images.generations" | "images.edits" | "videos.create" | "videos.content",
        "body_type": "json" | "multipart" | "none",
        "body": the JSON value, or the multipart text fields as a {name: string} object,
        "files": [{"field", "head_hex", "bytes"}] multipart file parts (optional),
        "query": {"variant": ...} (optional), "idempotency_key": header value (optional)}.
A long text is written {"repeat": text, "count": n} in a body field or the key, and stands for text repeated n times.
Output, accepted create: {"submission": parent job submission fields that are present, "ignored_fields": sorted,
"response_format": image calls only}; accepted content read: {"accepted": true};
refused: {"error": {"status", "type", "code", "message_key", plus "param" and "fields" where the spec sets them}}.

Workflows installed for the run are INSTALLED_WORKFLOWS. A `model` naming none of the mode's workflows leaves the
workflow to the mode's default (no `workflow_id` in the submission) and is listed as ignored. Parent validation
(MGEN-C-011) is modelled for the fields this file maps; its failures name every field, `param` the first in
FIELD_ORDER, the Field mapping table's order.
"""
import re

from mgap_spec_tables import number, number_range, string_key, word
from mgen_content_type import evaluate as sniff_content_type

INSTALLED_WORKFLOWS = {"text_to_image": ["flux-dev"], "image_to_image": ["flux-dev-edit"],
                       "text_to_video": ["wan-t2v"], "image_to_video": ["wan-i2v"]}
BODY_TYPES = {"images.generations": {"json"}, "images.edits": {"multipart"},
              "videos.create": {"json", "multipart"}, "videos.content": {"none"}}
MAPPED_FIELDS = {"prompt", "negative_prompt", "size", "seed", "steps", "model"}
ENDPOINT_FIELDS = {
    "images.generations": MAPPED_FIELDS | {"n", "response_format", "stream", "partial_images"},
    "images.edits": MAPPED_FIELDS | {"n", "response_format", "stream", "partial_images"},
    "videos.create": MAPPED_FIELDS | {"seconds"},
}
NUMERIC_FIELDS = {"n", "seed", "steps", "seconds", "partial_images"}
IMAGE_FILE_FIELDS = {"image", "image[]"}
FIELD_ORDER = ["prompt", "negative_prompt", "size", "seconds", "seed", "steps", "model", "image", "input_reference"]
SIZE = re.compile(r"^(\d+)x(\d+)$")
NUMERIC = re.compile(r"^-?\d+$")
PRINTABLE_ASCII = re.compile(r"^[\x20-\x7e]+$")


class Refusal(Exception):
    def __init__(self, status: int, error_type: str, code: str, message_key: str | None, **extra):
        super().__init__(code)
        self.error = {"status": status, "type": error_type, "code": code, "message_key": message_key, **extra}


def evaluate(request: dict) -> dict:
    try:
        return parse(expanded(request))
    except Refusal as refusal:
        return {"error": refusal.error}


def expanded(request: dict) -> dict:
    copy = dict(request)
    if isinstance(copy.get("body"), dict):
        copy["body"] = {name: repeated(value) for name, value in copy["body"].items()}
    if "idempotency_key" in copy:
        copy["idempotency_key"] = repeated(copy["idempotency_key"])
    return copy


def repeated(value):
    is_repeat = isinstance(value, dict) and set(value) == {"repeat", "count"}
    return value["repeat"] * value["count"] if is_repeat else value


def parse(request: dict) -> dict:
    endpoint = request["endpoint"]
    require_body_type(endpoint, request["body_type"])
    check_idempotency_key(request.get("idempotency_key"))
    if endpoint == "videos.content":
        check_variant(request.get("query", {}).get("variant"))
        return {"accepted": True}
    fields = numeric_fields(request["body"], request["body_type"])
    files = request.get("files", [])
    check_unsupported(endpoint, fields, files)
    submission = {"mode": mode_of(endpoint, files)}
    submission.update(size_of(fields.get("size")))
    check_parent_limits(submission["mode"], fields, files)
    submission.update(mapped_fields(fields, submission["mode"]))
    image = input_image(files)
    if image:
        submission["input_image"] = image["field"]
    if request.get("idempotency_key") is not None:
        submission["request_key"] = request["idempotency_key"]
    answer = {"submission": submission, "ignored_fields": ignored_fields(endpoint, fields, submission["mode"])}
    if endpoint.startswith("images."):
        answer["response_format"] = response_format(fields.get("response_format"))
    return answer


def require_body_type(endpoint: str, body_type: str) -> None:
    if body_type not in BODY_TYPES[endpoint]:
        raise Refusal(400, "invalid_request_error", "invalid_content_type",
                      string_key("mgap.error.invalid_content_type"))


def check_idempotency_key(key: str | None) -> None:
    if key is None:
        return
    if not (1 <= len(key) <= number("mgap.idempotency_key.max_chars")) or not PRINTABLE_ASCII.match(key):
        raise Refusal(400, "invalid_request_error", "invalid_input", string_key("mgap.error.idempotency_key"))


def check_variant(variant: str | None) -> None:
    if variant not in (None, "video"):
        raise unsupported("variant")


def numeric_fields(body, body_type: str) -> dict:
    if not isinstance(body, dict):
        raise Refusal(400, "existing", "invalid_type", None)
    if body_type != "multipart":
        return dict(body)
    return {name: int(value) if name in NUMERIC_FIELDS and NUMERIC.match(value) else value
            for name, value in body.items()}


def check_unsupported(endpoint: str, fields: dict, files: list) -> None:
    if endpoint.startswith("images."):
        if "n" in fields and not is_whole(fields["n"], number("mgap.n.max")):
            raise Refusal(400, "invalid_request_error", "unsupported_parameter", string_key("mgap.error.n_unsupported"),
                          param="n")
        if fields.get("stream") is True:
            raise unsupported("stream")
        if is_number(fields.get("partial_images")) and fields["partial_images"] > 0:
            raise unsupported("partial_images")
    if any(part["field"] == "mask" for part in files):
        raise unsupported("mask")
    if sum(part["field"] in IMAGE_FILE_FIELDS for part in files) > 1:
        raise unsupported("image")


def unsupported(param: str) -> Refusal:
    return Refusal(400, "invalid_request_error", "unsupported_parameter",
                   string_key("mgap.error.unsupported_parameter"), param=param)


def is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def is_whole(value, expected: int) -> bool:
    return is_number(value) and value == expected


def mode_of(endpoint: str, files: list) -> str:
    if endpoint == "images.generations":
        return "text_to_image"
    if endpoint == "images.edits":
        return "image_to_image"
    return "image_to_video" if any(part["field"] == "input_reference" for part in files) else "text_to_video"


def size_of(size) -> dict:
    if size is None or size == "auto":
        return {}
    parsed = SIZE.match(size) if isinstance(size, str) else None
    if not parsed:
        raise Refusal(400, "invalid_request_error", "invalid_input", string_key("mgap.error.invalid_size"),
                      param="size")
    return {"width": int(parsed.group(1)), "height": int(parsed.group(2))}


def check_parent_limits(mode: str, fields: dict, files: list) -> None:
    bad = [name for name in FIELD_ORDER if not is_within_limits(name, mode, fields, files)]
    if bad:
        raise Refusal(400, "invalid_request_error", "invalid_input", string_key("mgen.error.field_invalid"),
                      param=bad[0], fields=bad)


def is_within_limits(name: str, mode: str, fields: dict, files: list) -> bool:
    if name in ("prompt", "negative_prompt"):
        text = fields.get(name)
        if text is None:
            return name == "negative_prompt"
        return isinstance(text, str) and 0 < len(text) <= number("mgen.prompt.max_chars")
    if name in ("seconds", "seed", "steps") and name in fields:
        return is_in_range(fields[name], {"seconds": "mgen.video.length_s", "seed": "mgen.seed.range",
                                          "steps": "mgen.steps.range"}[name])
    if name == "image" and mode == "image_to_image":
        image = input_image(files)
        return image is not None and is_acceptable_image(image)
    if name == "input_reference" and mode == "image_to_video":
        return is_acceptable_image(input_image(files))
    return True


def is_in_range(value, range_key: str) -> bool:
    if isinstance(value, str) and NUMERIC.match(value):
        value = int(value)
    low, high = number_range(range_key)
    return is_number(value) and low <= value <= high


def input_image(files: list) -> dict | None:
    return next((part for part in files if part["field"] in IMAGE_FILE_FIELDS | {"input_reference"}), None)


def is_acceptable_image(part: dict) -> bool:
    is_typed = sniff_content_type({"head_hex": part["head_hex"], "purpose": "input"})["accepted"]
    return is_typed and part["bytes"] <= number("mgen.input.max_bytes")


def mapped_fields(fields: dict, mode: str) -> dict:
    mapped = {name: fields[name] for name in ("prompt", "negative_prompt", "seed", "steps") if name in fields}
    if "seconds" in fields:
        mapped["length_s"] = int(fields["seconds"])
    if fields.get("model") in INSTALLED_WORKFLOWS[mode]:
        mapped["workflow_id"] = fields["model"]
    return mapped


def ignored_fields(endpoint: str, fields: dict, mode: str) -> list[str]:
    ignored = {name for name in fields if name not in ENDPOINT_FIELDS[endpoint]}
    if "model" in fields and fields["model"] not in INSTALLED_WORKFLOWS[mode]:
        ignored.add("model")
    return sorted(ignored)


def response_format(value) -> str:
    if value is None:
        return word("mgap.response_format.default")
    if value not in ("b64_json", "url"):
        raise Refusal(400, "invalid_request_error", "invalid_input", string_key("mgap.error.invalid_response_format"),
                      param="response_format")
    return value
