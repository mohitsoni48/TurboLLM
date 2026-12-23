"""Where a model download's requests carry the Hugging Face token, and how many redirects it follows (DLSF-C-011).

Input: {"token_set": bool, "start": url, "redirects": [url, ...] | {"repeat": url, "times": n}}
       each redirect is the Location the previous request answered; the last request answers the file.
Output: {"requests": [{"origin": origin, "authorization": bool, "accept_encoding": "identity"}], "outcome": "fetched"
         | "error"}: the token goes only to the Hugging Face origin, never to a raw address's host, and once a redirect
        changes origin it is dropped for the rest of the chain; at most `value:dlsf.http.max_redirects` redirects are
        followed, and one more ends the row `error` without being requested.
"""
from urllib.parse import urlsplit

from dlsf_spec_tables import number

HUGGING_FACE_ORIGIN = "https://huggingface.co"


def evaluate(case: dict) -> dict:
    chain = redirect_chain(case["redirects"])
    current = case["start"]
    carries = case["token_set"] and origin(current) == HUGGING_FACE_ORIGIN
    requests = [request(current, carries)]
    for followed, location in enumerate(chain):
        if followed == number("dlsf.http.max_redirects"):
            return {"requests": requests, "outcome": "error"}
        carries = carries and origin(location) == origin(current)
        current = location
        requests.append(request(current, carries))
    return {"requests": requests, "outcome": "fetched"}


def redirect_chain(redirects) -> list[str]:
    if isinstance(redirects, dict):
        return [redirects["repeat"]] * redirects["times"]
    return list(redirects)


def origin(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def request(url: str, carries: bool) -> dict:
    return {"origin": origin(url), "authorization": carries, "accept_encoding": "identity"}
