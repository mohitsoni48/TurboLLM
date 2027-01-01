"""How an assistant reply's markdown image is rendered (MGCH-C-095, MGCH-C-112).

Only a source that parses as an absolute URL with scheme http or https is rendered as an image, as today; any other
source is rendered as its alt text in plain text (nothing for empty alt text) and nothing that loads a URL is made.

Input: {"src": the markdown image's source, "alt": its alt text}.
Output: {"render": "image" | "alt_text" | "nothing", "text": the plain text shown or null, "loads": whether the
client makes a request for the source}.
"""
from urllib.parse import urlsplit

LOADABLE_SCHEMES = {"http", "https"}


def evaluate(image: dict) -> dict:
    if is_absolute_web_url(image["src"]):
        return {"render": "image", "text": None, "loads": True}
    if image["alt"]:
        return {"render": "alt_text", "text": image["alt"], "loads": False}
    return {"render": "nothing", "text": None, "loads": False}


def is_absolute_web_url(source: str) -> bool:
    parts = urlsplit(source)
    return parts.scheme.lower() in LOADABLE_SCHEMES and bool(parts.netloc)
