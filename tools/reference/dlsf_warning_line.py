"""Whether a daemon log line is a well-formed report of a dropped download failure (DLSF-C-021, DLSF-C-105).

Input: {"line": text, "download_id": id | null (null: the failure concerns no one row), "secrets": [text, ...] (the
        Hugging Face token and the source address of the download)}
Output: {"valid": bool, "problems": [...]} with problems from: "not_one_line", "no_prefix", "no_download_id",
        "no_reason", "leaks_secret".
A report is one line prefixed `[downloads]`, names the download ID where one row is concerned, carries a reason after
the prefix, and contains no secret.
"""
PREFIX = "[downloads] "


def evaluate(case: dict) -> dict:
    line = case["line"]
    checks = [
        ("not_one_line", "\n" in line or "\r" in line),
        ("no_prefix", not line.startswith(PREFIX)),
        ("no_download_id", case["download_id"] is not None and case["download_id"] not in line),
        ("no_reason", len(line[len(PREFIX):].replace(case["download_id"] or "", "").strip()) == 0),
        ("leaks_secret", any(secret and secret in line for secret in case["secrets"])),
    ]
    problems = [name for name, failed in checks if failed]
    return {"valid": not problems, "problems": problems}
