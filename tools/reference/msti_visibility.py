"""The one media visibility rule of media-store-integrity MSTI-C-105, which decides who sees an API video (MSTI-C-006)
and keeps the parent's own visibility (MGEN-C-071).

Input:
  "credential":    "owner" (an owner key, an API key without a grant, or a request from this computer with no key)
                   | "remote" (a remote-access credential) | "link" (a Turbo Link token)
  "is_own_record": whether the record carries the credential's identity
  "own_only":      whether the caller asks for its own records only (the API's video endpoints do, the parent's
                   media routes do not)
Output: {"sees": bool}
"""


def evaluate(request: dict) -> dict:
    return {"sees": may_see(request["credential"], request["is_own_record"], request["own_only"])}


def may_see(credential: str, is_own_record: bool, own_only: bool) -> bool:
    if credential == "link" and not is_own_record:
        return False
    return not (own_only and credential == "remote" and not is_own_record)
