"""The one mapping from cause to HTTP answer of the media API's Errors table (MGAP-C-060, MGAP-C-107, MGAP-C-082).

Input: {"cause": a parent failure category or a refusal this sub-feature makes, "protocol": "openai" | "anthropic"}.
Output: {"status", "envelope": "openai" | "anthropic" | "existing", "type", "code", "message": the string keys
(or "parent_reason") the message is made of, in order}, plus {"marks_no_retry": true} on a reload-failed answer.
"existing" answers keep the body the gateway or credential middleware already sends; only status and code are set.
"""
from mgap_spec_tables import string_key

PASSED_THROUGH_502 = {"backend_failed", "output_unsupported", "output_too_large", "forward_forbidden"}
PASSED_THROUGH_503 = {"not_configured", "backend_start_failed", "backend_unreachable", "forward_not_configured",
                      "forward_unreachable"}
OWN_REFUSALS = {
    "invalid_input": (400, "invalid_input", "mgen.error.field_invalid"),
    "invalid_size": (400, "invalid_input", "mgap.error.invalid_size"),
    "invalid_response_format": (400, "invalid_input", "mgap.error.invalid_response_format"),
    "invalid_idempotency_key": (400, "invalid_input", "mgap.error.idempotency_key"),
    "n_unsupported": (400, "unsupported_parameter", "mgap.error.n_unsupported"),
    "unsupported_parameter": (400, "unsupported_parameter", "mgap.error.unsupported_parameter"),
    "invalid_content_type": (400, "invalid_content_type", "mgap.error.invalid_content_type"),
    "not_found": (404, "not_found", "mgap.error.not_found"),
    "method_not_allowed": (405, "method_not_allowed", "mgap.error.method_not_allowed"),
    "cancelled": (409, "cancelled", "mgap.error.cancelled"),
    "video_not_ready": (409, "video_not_ready", "mgap.error.video_not_ready"),
}
EXISTING_REFUSALS = {
    "not_a_json_object": (400, "invalid_type"),
    "no_key_remote": (401, "unauthorized"),
    "permission_denied": (403, "forbidden"),
    "body_over_cap": (413, "request_too_large"),
}


def evaluate(failure: dict) -> dict:
    cause = failure["cause"]
    if cause == "reload_failed":
        return reload_failed(failure["protocol"])
    if cause in EXISTING_REFUSALS:
        status, code = EXISTING_REFUSALS[cause]
        return {"status": status, "envelope": "existing", "type": "existing", "code": code, "message": ["existing"]}
    if cause in OWN_REFUSALS:
        status, code, message = OWN_REFUSALS[cause]
        return openai(status, "invalid_request_error", code, [string_key(message)])
    if cause == "queue_full":
        return openai(429, "rate_limit_error", "queue_full", [string_key("mgen.error.queue_full")])
    if cause in PASSED_THROUGH_502:
        return openai(502, "server_error", cause, ["parent_reason"])
    if cause in PASSED_THROUGH_503:
        setup = [string_key("mgen.setup.open_settings")] if cause == "not_configured" else []
        return openai(503, "server_error", cause, ["parent_reason", *setup])
    raise ValueError(f"no row of the Errors table for cause {cause!r}")


def openai(status: int, error_type: str, code: str, message: list[str]) -> dict:
    return {"status": status, "envelope": "openai", "type": error_type, "code": code, "message": message}


def reload_failed(protocol: str) -> dict:
    message = [string_key("mgen.error.reload_failed")]
    if protocol == "anthropic":
        answer = {"status": 503, "envelope": "anthropic", "type": "api_error", "code": None, "message": message}
    else:
        answer = openai(503, "model_not_loaded", "reload_failed", message)
    return {**answer, "marks_no_retry": True}
