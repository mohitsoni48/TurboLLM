"""TSUP-C-001.6: production files the feature may change.

Input: {"changed": [paths relative to the repository root, from the diff of the base against the candidate]}.
Test files, test support, end-to-end tests, documents and the spec set are not production. Of production files only
the atomic writer, the app shell (App or Shell), the app entry point and the three files that carry the test-only
import hold of TSUP-C-012 may change; what changed inside them is reviewed by inspect:tsup-production-scope.
Output: {"within_scope": bool, "allowed_changed": [paths], "outside": [paths]}, both sorted.
"""
import fnmatch

ALLOWED = {
    "turbollm/src/util/atomic-write.ts",
    "turbollm/web/src/App.tsx",
    "turbollm/web/src/components/Shell.tsx",
    "turbollm/web/src/main.tsx",
    "turbollm/src/media/gallery/import/archive-import.ts",
    "turbollm/src/media/gallery/gallery-module.ts",
    "turbollm/src/media/media-boot.ts",
}
NOT_PRODUCTION = (
    "*.test.ts", "*.test.tsx", "*/test/*", "*/test-support/*", "turbollm/web/e2e/*",
    "*.md", "specs/*", "tools/*", "dexter-reports/*",
)


def evaluate(request: dict) -> dict:
    production = [p for p in request["changed"] if not any(fnmatch.fnmatch(p, pattern) for pattern in NOT_PRODUCTION)]
    outside = sorted(p for p in production if p not in ALLOWED)
    return {"within_scope": not outside, "allowed_changed": sorted(p for p in production if p in ALLOWED),
            "outside": outside}
