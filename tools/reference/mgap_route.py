"""Dispatch and capability of the media endpoints (MGAP-C-101, MGAP-C-108, MGAP-A-001).

Input: {"method", "path", "server": "daemon" | "link_facade" | "phone_daemon"}.
Output: {"answer": endpoint name, "405", "404" or "not_media", "capability": the remote-access capability the
credential middleware asks for, or null where the middleware asks none}.

Paths match exactly with one trailing slash forgiven; `{id}` is one non-empty path segment. A known path with
another method answers 405; any other path under /v1/videos/ answers 404. The Turbo Link façade dispatches none of
these paths, and the phone's daemon serves none of them in this version, so both answer 404.
"""
import re

ENDPOINTS = (
    (re.compile(r"^/v1/images/generations$"), {"POST": "images.generations"}),
    (re.compile(r"^/v1/images/edits$"), {"POST": "images.edits"}),
    (re.compile(r"^/v1/videos$"), {"POST": "videos.create", "GET": "videos.list"}),
    (re.compile(r"^/v1/videos/[^/]+$"), {"GET": "videos.retrieve", "DELETE": "videos.delete"}),
    (re.compile(r"^/v1/videos/[^/]+/content$"), {"GET": "videos.content"}),
)
VIDEOS_PREFIX = "/v1/videos/"
MEDIA_CAPABILITY = "media:generate"
GENERAL_V1_CAPABILITY = "models:use"


def evaluate(request: dict) -> dict:
    path = forgive_trailing_slash(request["path"])
    if request["server"] != "daemon":
        return {"answer": "404", "capability": None}
    return {"answer": dispatch(request["method"], path), "capability": capability(path)}


def forgive_trailing_slash(path: str) -> str:
    return path[:-1] if path.endswith("/") and not path.endswith("//") else path


def dispatch(method: str, path: str) -> str:
    for pattern, methods in ENDPOINTS:
        if pattern.match(path):
            return methods.get(method, "405")
    return "404" if path.startswith(VIDEOS_PREFIX) else "not_media"


def capability(path: str) -> str:
    is_media = any(pattern.match(path) for pattern, _ in ENDPOINTS) or path.startswith(VIDEOS_PREFIX)
    return MEDIA_CAPABILITY if is_media else GENERAL_V1_CAPABILITY
