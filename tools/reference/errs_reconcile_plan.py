"""Expected host record reads and deletes of one link-return reconciliation on a forwarding device (ERRS-C-010.7 to
ERRS-C-010.13, ERRS-C-104), used to judge the link-return flow.

Input: {"link": str, "listing_began_ms": int,
        "device_items": [{"id": str, "link": str, "recorded_ms": int}] live on the device,
        "pages": [[media IDs]] the host lists for this link, in page order,
        "pages_read": how many pages the host answered before it became unreachable (len(pages) when all),
        "host_records": {media ID: "live" | "deleted" | "unreachable" | "forbidden" | "not_found"} the host record
                        read answers, for every item the reconciliation may read}
Output: {"record_reads": sorted media IDs read once each, "deleted": sorted media IDs, "announced": same IDs,
         "sent_to_host": []}
Nothing is read or deleted unless every page was read. Then every item of this link recorded before the listing began
that no page named is read once, and only those whose record is `deleted` are deleted.
"""
DELETED = "deleted"


def evaluate(case: dict) -> dict:
    reads = sorted(unlisted_items(case)) if case["pages_read"] == len(case["pages"]) else []
    deleted = [media_id for media_id in reads if record_of(case, media_id) == DELETED]
    return {"record_reads": reads, "deleted": deleted, "announced": deleted, "sent_to_host": []}


def unlisted_items(case: dict) -> set[str]:
    listed = {media_id for page in case["pages"] for media_id in page}
    return {item["id"] for item in case["device_items"]
            if item["link"] == case["link"] and item["recorded_ms"] < case["listing_began_ms"]
            and item["id"] not in listed}


def record_of(case: dict, media_id: str) -> str:
    if media_id not in case["host_records"]:
        raise ValueError(f"the case scripts no host record for {media_id}, which the reconciliation reads")
    return case["host_records"][media_id]
