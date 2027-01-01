"""What the daemon does at start with the download list file it finds (DLSF-C-023, DLSF-C-102).

Input: {"list_file": "absent" | "parses" | "does_not_parse" | "unreadable" (exists, read refused), "set_aside": "ok" |
        "fails" (whether renaming the file in its folder succeeds; only tried for a file that cannot be used)}
Output: {"restores_rows": bool, "set_aside": bool (the file is kept byte for byte under a new name before any list
        write), "list_written": bool (later row changes write the download list), "warnings": ["list_unreadable",
        "list_not_written"] in the order written, each one `[downloads]` line (dlsf_warning_line)}
A list that does not exist is not unreadable. When the unusable file cannot be set aside, the list is not written for
the rest of the run, so the old file is never overwritten (Assumption of DLSF-C-023).
"""
USABLE = {"absent": False, "parses": True}


def evaluate(case: dict) -> dict:
    state = case["list_file"]
    if state in USABLE:
        return {"restores_rows": USABLE[state], "set_aside": False, "list_written": True, "warnings": []}
    if state not in ("does_not_parse", "unreadable"):
        raise ValueError(f"unknown list_file state {state!r}")
    kept_aside = case["set_aside"] == "ok"
    warnings = ["list_unreadable"] if kept_aside else ["list_unreadable", "list_not_written"]
    return {"restores_rows": False, "set_aside": kept_aside, "list_written": kept_aside, "warnings": warnings}
