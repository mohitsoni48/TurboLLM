"""Expected device answer for one forwarded item from the media host's answer (ERRS-C-010.1 to ERRS-C-010.6,
ERRS-C-104), used to judge the forwarding flows.

Input: {"host": {"kind": "unreachable"} | {"kind": "answer", "status": int, "deleted": bool},
        "operation": "read" | "download_address" | "view_address"}, an address being asked for with that purpose
Output: {"host_record": "live" | "deleted" | "unreachable" | "forbidden" | "not_found",
         "answer": "record" | "address" | "deleted_view" | "host_unreachable" | "forward_forbidden" | "not_found",
         "device_record": "live" | "deleted", "announced": 0 | 1, "queued_for_host": false}
Only the five host answers the spec names are modelled: a 2xx record, a 2xx record marked deleted, no answer, 403
and 404.
"""
ANSWERS = {
    "read": {"live": "record", "deleted": "deleted_view"},
    "download_address": {"live": "address", "deleted": "not_found"},
    "view_address": {"live": "address", "deleted": "not_found"},
}
REFUSALS = {"unreachable": "host_unreachable", "forbidden": "forward_forbidden", "not_found": "not_found"}


def evaluate(case: dict) -> dict:
    record = host_record(case["host"])
    answer = ANSWERS[case["operation"]].get(record) or REFUSALS[record]
    is_deleted = record == "deleted"
    return {
        "host_record": record,
        "answer": answer,
        "device_record": "deleted" if is_deleted else "live",
        "announced": 1 if is_deleted else 0,
        "queued_for_host": False,
    }


def host_record(host: dict) -> str:
    if host["kind"] == "unreachable":
        return "unreachable"
    status = host["status"]
    if status == 403:
        return "forbidden"
    if status == 404:
        return "not_found"
    if 200 <= status < 300:
        return "deleted" if host["deleted"] else "live"
    raise ValueError(f"host status {status} is not one the spec names")
