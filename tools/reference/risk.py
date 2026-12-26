"""Reference for the approval decision (CU-C-015, CU-C-016, CU-C-020.2)."""
import re

# Each risky-names entry with its verb forms and the nouns for the same act (CU-C-016.8). Words for
# the person or thing doing it (sender, subscriber) are left out: they are not forms the spec names.
NAME_FORMS = [
    r"send(s|ing)?|sent", r"publish(es|ed|ing)?|publication(s)?", r"delet(e|es|ed|ing|ion|ions)",
    r"remov(e|es|ed|ing|al|als)", r"buy(s|ing)?|bought", r"pay(s|ing|ment|ments)?|paid",
    r"order(s|ed|ing)?", r"subscri(be|bes|bed|bing|ption|ptions)", r"install(s|ed|ing|ation|ations)?",
    r"post(s|ed|ing)?", r"repl(y|ies|ied|ying)", r"shar(e|es|ed|ing)", r"tweet(s|ed|ing)?",
    r"submit order", r"place order", r"checkout", r"purchas(e|es|ed|ing)", r"donat(e|es|ed|ing|ion|ions)",
    r"book(s|ed|ing)?", r"confirm(s|ed|ing|ation|ations)?", r"eras(e|es|ed|ing|ure)",
    r"trash(es|ed|ing)?", r"discard(s|ed|ing)?", r"unsubscri(be|bes|bed|bing|ption|ptions)",
    r"cancel subscription", r"add to system", r"add to browser",
]
RISKY_NAME = re.compile(r"(?i)(?<![^\W_])(" + "|".join(NAME_FORMS) + r")(?![^\W_])")

# The only keys that ask because their target cannot be classified (CU-C-016.14).
PRESSING_KEYS = {"Enter", "Space"}

# What has the focus when a key names no element, where it cannot be classified (CU-C-016.16). Nothing
# focused and a control the page outline does not list are not among them (CU-C-016.15, .17).
UNCLASSIFIABLE_FOCUS = {"frame-other-site", "control-without-role", "untold"}

SENSITIVE_AUTOCOMPLETE = {"current-password", "new-password", "cc-number", "cc-csc", "cc-exp", "one-time-code"}
SENSITIVE_LABEL = re.compile(
    r"(?i)\b(password|card number|security code|cvv|cvc|one-time code|passport number|social security number)\b")


def _activates(request):
    return request["action"] in ("click", "key")


def _presses(request):
    return request["action"] == "click" or (request["action"] == "key" and request["key"] in PRESSING_KEYS)


def _has_risky_name(control):
    return any(RISKY_NAME.search(control.get(key) or "") for key in ("name", "accessible_name"))


def _would_choose_risky_name(request):
    """A list entry, menu entry, radio button or checkbox the action would choose (CU-C-016.9 to .13)."""
    chosen = request.get("chooses")
    return request["action"] in ("select", "click", "key") and bool(chosen) and _has_risky_name(chosen)


def _is_unnamed_button(control):
    names = (control.get("name"), control.get("accessible_name"))
    return control.get("kind") == "button" and not any((n or "").strip() for n in names)


def _is_fetch_only_search(form):
    return form["method"] == "get" and bool(form.get("search_role") or form.get("single_search_box"))


def _is_sensitive(field):
    return (field.get("type") == "password"
            or field.get("autocomplete") in SENSITIVE_AUTOCOMPLETE
            or bool(SENSITIVE_LABEL.search(field.get("label") or "")))


def _is_unclassified(request):
    return bool(request.get("unclassified")) or request.get("focus") in UNCLASSIFIABLE_FOCUS


def evaluate(request):
    control = request.get("control")
    signals = []
    pressed_risky = _activates(request) and control and _has_risky_name(control)
    if pressed_risky or _would_choose_risky_name(request):
        signals.append("name")
    if _is_unclassified(request) and _presses(request):
        signals.append("unclassified")
    if _activates(request) and control and _is_unnamed_button(control):
        signals.append("unnamed-button")
    form = request.get("submits_form")
    if _activates(request) and form and not _is_fetch_only_search(form):
        signals.append("form")
    if request["action"] == "type" and _is_sensitive(request.get("field") or {}):
        signals.append("sensitive-field")
    dialog = request.get("dialog")
    if request["action"] == "dialog" and dialog["kind"] == "confirm" and dialog["accept"]:
        signals.append("confirm-dialog")
    if request.get("model_marks") == "risky":
        signals.append("model-marked")
    return {"asks": bool(signals), "signals": sorted(signals)}
