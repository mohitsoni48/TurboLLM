# Trace · test support

One line per requirement and design record ID. Refs resolve to `### kind:name` blocks in `checks.md` and to vector cases in `vectors/`, each checked by its reference in `tools/reference/` (`tsup_*.py`). Run the checker with this folder's configuration, which also traces the design records: `python3 -B tools/check_specs.py specs --config specs/test-support/validation/spec-checker.json --scope test-support`. No criterion is deferred at revision 3.

- TSUP-C-001: measure:tsup-daemon-suites-unchanged, measure:tsup-web-suites-unchanged, measure:tsup-characterisation-before-after, review:tsup-assertions-kept, inspect:tsup-production-scope, vector:tsup_suite_compare/sc-001, vector:tsup_suite_compare/sc-002, vector:tsup_suite_compare/sc-003, vector:tsup_suite_compare/sc-004, vector:tsup_suite_compare/sc-005, vector:tsup_suite_compare/sc-006, vector:tsup_suite_compare/sc-007, vector:tsup_suite_compare/sc-008, vector:tsup_suite_compare/sc-009, vector:tsup_assertion_kept/ak-001, vector:tsup_assertion_kept/ak-002, vector:tsup_assertion_kept/ak-003, vector:tsup_assertion_kept/ak-004, vector:tsup_assertion_kept/ak-005, vector:tsup_assertion_kept/ak-006, vector:tsup_assertion_kept/ak-007, vector:tsup_assertion_kept/ak-008, vector:tsup_production_scope/ps-001, vector:tsup_production_scope/ps-002, vector:tsup_production_scope/ps-003, vector:tsup_production_scope/ps-004, vector:tsup_production_scope/ps-005, vector:tsup_production_scope/ps-006, vector:tsup_production_scope/ps-007
- TSUP-C-002: measure:tsup-stable-runs, review:tsup-assertions-kept, vector:tsup_stable_runs/sr-001, vector:tsup_stable_runs/sr-002, vector:tsup_stable_runs/sr-003, vector:tsup_stable_runs/sr-004, vector:tsup_stable_runs/sr-005, vector:tsup_stable_runs/sr-006, vector:tsup_stable_runs/sr-007, vector:tsup_stable_runs/sr-008
- TSUP-C-010: flow:tsup-wait-accepted, inspect:tsup-wait-deadlines
- TSUP-C-011: inspect:tsup-no-fixed-delay, vector:tsup_fixed_delay/fd-001, vector:tsup_fixed_delay/fd-002, vector:tsup_fixed_delay/fd-003, vector:tsup_fixed_delay/fd-004, vector:tsup_fixed_delay/fd-005, vector:tsup_fixed_delay/fd-006, vector:tsup_fixed_delay/fd-007, vector:tsup_fixed_delay/fd-008, vector:tsup_fixed_delay/fd-009, vector:tsup_fixed_delay/fd-010
- TSUP-C-012: flow:tsup-stop-mid-import-order, contract:tsup-import-unheld
- TSUP-C-020: inspect:tsup-one-boot-seam, flow:tsup-restart-keeps-seams, flow:tsup-forwarder-restart-keeps-seams
- TSUP-C-021: contract:tsup-boot-options-typed, flow:tsup-boot-options-reach
- TSUP-C-022: flow:tsup-gpu-rig-injection, inspect:tsup-gpu-rig-no-copies
- TSUP-C-030: inspect:tsup-no-private-reads, inspect:tsup-one-storage-probe, flow:tsup-storage-probe-read-only, vector:tsup_private_access/pa-001, vector:tsup_private_access/pa-002, vector:tsup_private_access/pa-003, vector:tsup_private_access/pa-004, vector:tsup_private_access/pa-005, vector:tsup_private_access/pa-006, vector:tsup_private_access/pa-007
- TSUP-C-031: flow:tsup-ingress-callers, vector:tsup_ingress/in-001, vector:tsup_ingress/in-002, vector:tsup_ingress/in-003, vector:tsup_ingress/in-004, vector:tsup_ingress/in-005
- TSUP-C-032: flow:tsup-caller-revoke, vector:tsup_ingress/in-006, vector:tsup_ingress/in-007, vector:tsup_ingress/in-008
- TSUP-C-033: contract:tsup-atomic-bytes, inspect:tsup-fake-model-bytes
- TSUP-C-034: flow:tsup-log-capture, inspect:tsup-one-log-capture, vector:tsup_log_capture/lc-001, vector:tsup_log_capture/lc-002, vector:tsup_log_capture/lc-003, vector:tsup_log_capture/lc-004, vector:tsup_log_capture/lc-005, vector:tsup_log_capture/lc-006, vector:tsup_log_capture/lc-007
- TSUP-C-040: flow:tsup-one-route-table, inspect:tsup-fetch-replaced-once
- TSUP-C-041: flow:tsup-one-media-store, inspect:tsup-one-media-store
- TSUP-C-042: flow:tsup-toast-in-app, flow:tsup-toast-running-app, inspect:tsup-no-test-toast-host
- TSUP-C-043: inspect:tsup-gallery-daemon-split
- TSUP-C-044: inspect:tsup-chat-import-over-http
- TSUP-D-001: measure:tsup-characterisation-before-after
- TSUP-D-002: flow:tsup-wait-accepted, inspect:tsup-wait-deadlines
- TSUP-D-003: flow:tsup-stop-mid-import-order, flow:tsup-one-route-table
- TSUP-D-004: inspect:tsup-one-boot-seam, inspect:tsup-one-storage-probe, inspect:tsup-one-log-capture, flow:tsup-ingress-callers, flow:tsup-one-route-table, inspect:tsup-one-media-store
- TSUP-D-005: inspect:tsup-production-scope, contract:tsup-atomic-bytes, flow:tsup-toast-running-app
- TSUP-D-006: inspect:tsup-gallery-daemon-split, inspect:tsup-chat-import-over-http
