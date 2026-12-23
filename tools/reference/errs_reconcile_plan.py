"""Expected deletes of one link-return reconciliation on a forwarding device (ERRS-C-010.7 to ERRS-C-010.10,
ERRS-C-104), used to judge the link-return flow.

Input: {"link": str, "listing_began_ms": int,
        "device_items": [{"id": str, "link": str, "recorded_ms": int}] live on the device,
        "pages": [[media IDs]] the host lists for this link, in page order,
        "pages_read": how many pages the host answered before it became unreachable (len(pages) when all)}
Output: {"deleted": sorted media IDs, "announced": same IDs, "sent_to_host": []}
Nothing is deleted unless every page was read; then every item of this link recorded before the listing began that
no page named is deleted.
"""


def evaluate(case: dict) -> dict:
    deleted = sorted(missing_items(case)) if case["pages_read"] == len(case["pages"]) else []
    return {"deleted": deleted, "announced": deleted, "sent_to_host": []}


def missing_items(case: dict) -> set[str]:
    listed = {media_id for page in case["pages"] for media_id in page}
    return {item["id"] for item in case["device_items"]
            if item["link"] == case["link"] and item["recorded_ms"] < case["listing_began_ms"]
            and item["id"] not in listed}
