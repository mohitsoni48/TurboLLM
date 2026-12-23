# Trace · route modules

One line per requirement ID. Method refs resolve to `### kind:name` blocks in `checks.md`; vector refs to cases in `vectors/`, each checked by `tools/reference/<stem>.py`. Which criterion each method proves is written in its block; the criteria of each product requirement are listed below. No criterion is deferred.

- RTMD-C-001: contract:rtmd-route-inventory, contract:rtmd-code-conversation-gate, contract:rtmd-mcp-routine-gate, contract:rtmd-ext-audit-then-scope, contract:rtmd-outside-routes-unchanged, contract:rtmd-code-routes-presence, flow:rtmd-startup-reconcile, vector:rtmd_inventory_diff/iv-001, vector:rtmd_inventory_diff/iv-002, vector:rtmd_inventory_diff/iv-003, vector:rtmd_inventory_diff/iv-004, vector:rtmd_inventory_diff/iv-005
- RTMD-C-002: contract:rtmd-chat-corpus-replay, flow:rtmd-corpus-on-base, inspect:rtmd-suites-unchanged, vector:rtmd_normalise/nm-001, vector:rtmd_normalise/nm-002, vector:rtmd_normalise/nm-003, vector:rtmd_normalise/nm-004, vector:rtmd_normalise/nm-005, vector:rtmd_replay_judge/rj-001, vector:rtmd_replay_judge/rj-006, vector:rtmd_replay_judge/rj-009, vector:rtmd_replay_judge/rj-010
- RTMD-C-003: contract:rtmd-code-corpus-replay, vector:rtmd_replay_judge/rj-001
- RTMD-C-004: contract:rtmd-ext-corpus-replay, contract:rtmd-ext-generate-202, flow:rtmd-ext-idempotent-replay, vector:rtmd_replay_judge/rj-007
- RTMD-C-005: contract:rtmd-send-refusal-order, flow:rtmd-refused-send-stores-nothing, contract:rtmd-send-body-cap, flow:rtmd-send-stream, flow:rtmd-concurrent-sends, flow:rtmd-send-survives-close, flow:rtmd-live-audio-frames, contract:rtmd-capability-refusals, flow:rtmd-code-routine-decision, vector:rtmd_send_refusal_order/so-001, vector:rtmd_send_refusal_order/so-002, vector:rtmd_send_refusal_order/so-003, vector:rtmd_send_refusal_order/so-004, vector:rtmd_send_refusal_order/so-005, vector:rtmd_send_refusal_order/so-006, vector:rtmd_send_refusal_order/so-007, vector:rtmd_send_refusal_order/so-008, vector:rtmd_send_refusal_order/so-009, vector:rtmd_send_refusal_order/so-010, vector:rtmd_send_refusal_order/so-011, vector:rtmd_send_refusal_order/so-012, vector:rtmd_send_refusal_order/so-013, vector:rtmd_send_refusal_order/so-014, vector:rtmd_body_read/br-011, vector:rtmd_body_read/br-012, vector:rtmd_body_read/br-013, vector:rtmd_body_read/br-015, vector:rtmd_replay_judge/rj-008
- RTMD-C-006: flow:rtmd-held-send
- RTMD-C-007: contract:rtmd-continue-refusals, flow:rtmd-regenerate
- RTMD-C-008: flow:rtmd-chat-viewer, flow:rtmd-chat-viewer-revoked
- RTMD-C-009: flow:rtmd-code-stream, flow:rtmd-code-stream-revoked
- RTMD-C-010: flow:rtmd-ext-streams, contract:rtmd-ext-after-cursor, vector:rtmd_after_cursor/ac-001, vector:rtmd_after_cursor/ac-002, vector:rtmd_after_cursor/ac-003, vector:rtmd_after_cursor/ac-004, vector:rtmd_after_cursor/ac-005, vector:rtmd_after_cursor/ac-006, vector:rtmd_after_cursor/ac-007, vector:rtmd_after_cursor/ac-008, vector:rtmd_after_cursor/ac-009, vector:rtmd_after_cursor/ac-010
- RTMD-C-011: contract:rtmd-malformed-body, contract:rtmd-malformed-sweep, contract:rtmd-shared-reader-unchanged, inspect:rtmd-corpus-changes-listed, vector:rtmd_body_read/br-001, vector:rtmd_body_read/br-002, vector:rtmd_body_read/br-003, vector:rtmd_body_read/br-004, vector:rtmd_body_read/br-005, vector:rtmd_body_read/br-006, vector:rtmd_body_read/br-007, vector:rtmd_body_read/br-008, vector:rtmd_body_read/br-009, vector:rtmd_body_read/br-010, vector:rtmd_body_read/br-011, vector:rtmd_body_read/br-012, vector:rtmd_body_read/br-013, vector:rtmd_body_read/br-014, vector:rtmd_body_read/br-015, vector:rtmd_body_read/br-016, vector:rtmd_malformed_answer/ma-001, vector:rtmd_malformed_answer/ma-002, vector:rtmd_malformed_answer/ma-003, vector:rtmd_malformed_answer/ma-004, vector:rtmd_malformed_answer/ma-005, vector:rtmd_malformed_answer/ma-006, vector:rtmd_malformed_answer/ma-007, vector:rtmd_malformed_answer/ma-008, vector:rtmd_replay_judge/rj-002, vector:rtmd_replay_judge/rj-003, vector:rtmd_replay_judge/rj-004, vector:rtmd_replay_judge/rj-005
- RTMD-C-012: flow:rtmd-ext-revoked-stream
- RTMD-C-013: flow:rtmd-side-call-log, vector:rtmd_side_call_log/sl-001, vector:rtmd_side_call_log/sl-002, vector:rtmd_side_call_log/sl-003, vector:rtmd_side_call_log/sl-004, vector:rtmd_side_call_log/sl-005, vector:rtmd_side_call_log/sl-006, vector:rtmd_side_call_log/sl-007, vector:rtmd_side_call_log/sl-008
- RTMD-C-014: inspect:rtmd-chat-entry-point, inspect:rtmd-code-entry-point, inspect:rtmd-generate-steps, inspect:rtmd-limits-from-profile, measure:rtmd-module-size, measure:rtmd-function-complexity, inspect:rtmd-no-suppressions-lint, contract:rtmd-send-steps-alone, vector:rtmd_quality_limits/ql-001, vector:rtmd_quality_limits/ql-002, vector:rtmd_quality_limits/ql-003, vector:rtmd_quality_limits/ql-004, vector:rtmd_quality_limits/ql-005, vector:rtmd_quality_limits/ql-006
- RTMD-C-101: contract:rtmd-chat-corpus-replay, contract:rtmd-code-corpus-replay, contract:rtmd-ext-corpus-replay, flow:rtmd-corpus-on-base, inspect:rtmd-suites-unchanged, inspect:rtmd-corpus-changes-listed, vector:rtmd_replay_judge/rj-001, vector:rtmd_replay_judge/rj-002, vector:rtmd_replay_judge/rj-003, vector:rtmd_replay_judge/rj-004, vector:rtmd_replay_judge/rj-005, vector:rtmd_replay_judge/rj-006, vector:rtmd_replay_judge/rj-007, vector:rtmd_replay_judge/rj-008, vector:rtmd_replay_judge/rj-009, vector:rtmd_replay_judge/rj-010, vector:rtmd_normalise/nm-001, vector:rtmd_normalise/nm-002, vector:rtmd_normalise/nm-003, vector:rtmd_normalise/nm-004, vector:rtmd_normalise/nm-005
- RTMD-C-102: contract:rtmd-route-inventory, contract:rtmd-code-conversation-gate, contract:rtmd-mcp-routine-gate, contract:rtmd-outside-routes-unchanged, flow:rtmd-startup-reconcile, inspect:rtmd-chat-entry-point
- RTMD-C-103: contract:rtmd-send-refusal-order, flow:rtmd-refused-send-stores-nothing, flow:rtmd-concurrent-sends, flow:rtmd-held-send, flow:rtmd-regenerate, flow:rtmd-chat-viewer, flow:rtmd-code-routine-decision, contract:rtmd-send-steps-alone
- RTMD-C-104: contract:rtmd-code-routes-presence, flow:rtmd-code-stream, flow:rtmd-code-stream-revoked, inspect:rtmd-code-entry-point
- RTMD-C-105: contract:rtmd-ext-audit-then-scope, flow:rtmd-ext-idempotent-replay, flow:rtmd-ext-streams, flow:rtmd-ext-revoked-stream, inspect:rtmd-generate-steps
- RTMD-C-106: contract:rtmd-malformed-body, contract:rtmd-send-body-cap, contract:rtmd-shared-reader-unchanged, vector:rtmd_body_read/br-001, vector:rtmd_body_read/br-002, vector:rtmd_body_read/br-003, vector:rtmd_body_read/br-004, vector:rtmd_body_read/br-005, vector:rtmd_body_read/br-006, vector:rtmd_body_read/br-007, vector:rtmd_body_read/br-008, vector:rtmd_body_read/br-009, vector:rtmd_body_read/br-010, vector:rtmd_body_read/br-011, vector:rtmd_body_read/br-012, vector:rtmd_body_read/br-013, vector:rtmd_body_read/br-014, vector:rtmd_body_read/br-015, vector:rtmd_body_read/br-016
- RTMD-C-107: inspect:rtmd-limits-from-profile, measure:rtmd-module-size, measure:rtmd-function-complexity, inspect:rtmd-no-suppressions-lint, vector:rtmd_quality_limits/ql-001, vector:rtmd_quality_limits/ql-002, vector:rtmd_quality_limits/ql-003, vector:rtmd_quality_limits/ql-004, vector:rtmd_quality_limits/ql-005, vector:rtmd_quality_limits/ql-006
- RTMD-C-108: flow:rtmd-side-call-log, vector:rtmd_side_call_log/sl-001, vector:rtmd_side_call_log/sl-002, vector:rtmd_side_call_log/sl-003, vector:rtmd_side_call_log/sl-004, vector:rtmd_side_call_log/sl-005, vector:rtmd_side_call_log/sl-006, vector:rtmd_side_call_log/sl-007, vector:rtmd_side_call_log/sl-008

## Criteria per requirement

RTMD-C-001 holds RTMD-C-001.1 to RTMD-C-001.8; each is named in the `checks.md` block that proves it.

RTMD-C-002 holds RTMD-C-002.1 to RTMD-C-002.9; each is named in the `checks.md` block that proves it.

RTMD-C-003 holds RTMD-C-003.1 to RTMD-C-003.5; each is named in the `checks.md` block that proves it.

RTMD-C-004 holds RTMD-C-004.1 to RTMD-C-004.4; each is named in the `checks.md` block that proves it.

RTMD-C-005 holds RTMD-C-005.1 to RTMD-C-005.9; each is named in the `checks.md` block that proves it.

RTMD-C-006 holds RTMD-C-006.1 to RTMD-C-006.3; each is named in the `checks.md` block that proves it.

RTMD-C-007 holds RTMD-C-007.1 to RTMD-C-007.5; each is named in the `checks.md` block that proves it.

RTMD-C-008 holds RTMD-C-008.1 to RTMD-C-008.5; each is named in the `checks.md` block that proves it.

RTMD-C-009 holds RTMD-C-009.1, RTMD-C-009.2; each is named in the `checks.md` block that proves it.

RTMD-C-010 holds RTMD-C-010.1 to RTMD-C-010.4; each is named in the `checks.md` block that proves it.

RTMD-C-011 holds RTMD-C-011.1 to RTMD-C-011.8; each is named in the `checks.md` block that proves it.

RTMD-C-012 holds RTMD-C-012.1 to RTMD-C-012.4; each is named in the `checks.md` block that proves it.

RTMD-C-013 holds RTMD-C-013.1 to RTMD-C-013.3; each is named in the `checks.md` block that proves it.

RTMD-C-014 holds RTMD-C-014.1 to RTMD-C-014.7; each is named in the `checks.md` block that proves it.
