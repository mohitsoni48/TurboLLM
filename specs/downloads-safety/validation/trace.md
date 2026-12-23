# Trace · downloads safety

One line per requirement ID of `common.md` and `web.md` (`android.md` is a stub with no requirements). Refs resolve to `### kind:name` blocks in `checks.md` and to vector cases in `vectors/`, each checked by `tools/reference/<stem>.py`. No criterion is deferred at revision 3.

- DLSF-C-001: contract:dlsf-resume-continues, vector:dlsf_resume_reply/rr-001, vector:dlsf_resume_reply/rr-002, vector:dlsf_resume_reply/rr-003, vector:dlsf_resume_reply/rr-004
- DLSF-C-002: contract:dlsf-restart-restores, contract:dlsf-legacy-download-list, vector:dlsf_restore/rl-001, vector:dlsf_restore/rl-002, vector:dlsf_restore/rl-003, vector:dlsf_restore/rl-004
- DLSF-C-003: contract:dlsf-416-settled, vector:dlsf_resume_reply/rr-005, vector:dlsf_resume_reply/rr-006, vector:dlsf_resume_reply/rr-007, vector:dlsf_resume_reply/rr-008
- DLSF-C-004: contract:dlsf-changed-source, vector:dlsf_resume_reply/rr-009, vector:dlsf_resume_reply/rr-010, vector:dlsf_resume_reply/rr-011, vector:dlsf_resume_reply/rr-012, vector:dlsf_resume_reply/rr-013, vector:dlsf_resume_reply/rr-014, vector:dlsf_resume_reply/rr-015, vector:dlsf_resume_reply/rr-016, vector:dlsf_resume_reply/rr-017, vector:dlsf_resume_reply/rr-018, vector:dlsf_resume_reply/rr-019, vector:dlsf_resume_reply/rr-020
- DLSF-C-005: contract:dlsf-body-end-failures, vector:dlsf_transfer_end/te-003, vector:dlsf_transfer_end/te-004, vector:dlsf_transfer_end/te-005, vector:dlsf_transfer_end/te-006, vector:dlsf_transfer_end/te-007, vector:dlsf_transfer_end/te-008
- DLSF-C-006: contract:dlsf-disk-rule, vector:dlsf_disk_rule/dr-001, vector:dlsf_disk_rule/dr-002, vector:dlsf_disk_rule/dr-003, vector:dlsf_disk_rule/dr-004, vector:dlsf_disk_rule/dr-005, vector:dlsf_disk_rule/dr-006, vector:dlsf_disk_rule/dr-007
- DLSF-C-007: contract:dlsf-resume-continues, contract:dlsf-cancel-and-stop
- DLSF-C-008: contract:dlsf-one-writer, vector:dlsf_one_writer/ow-001, vector:dlsf_one_writer/ow-002, vector:dlsf_one_writer/ow-003, vector:dlsf_one_writer/ow-004, vector:dlsf_one_writer/ow-005, vector:dlsf_one_writer/ow-006, vector:dlsf_one_writer/ow-007, vector:dlsf_one_writer/ow-008
- DLSF-C-009: contract:dlsf-queue-limits, vector:dlsf_queue_limits/ql-001, vector:dlsf_queue_limits/ql-002, vector:dlsf_queue_limits/ql-003, vector:dlsf_queue_limits/ql-004, vector:dlsf_queue_limits/ql-005
- DLSF-C-010: contract:dlsf-rescan-and-provenance, vector:dlsf_rescan_schedule/rs-001, vector:dlsf_rescan_schedule/rs-002, vector:dlsf_rescan_schedule/rs-003, vector:dlsf_rescan_schedule/rs-004, vector:dlsf_rescan_schedule/rs-005, vector:dlsf_rescan_schedule/rs-006, vector:dlsf_rescan_schedule/rs-007, vector:dlsf_rescan_schedule/rs-008, vector:dlsf_transfer_end/te-002
- DLSF-C-011: contract:dlsf-token-and-redirects, vector:dlsf_redirect_credentials/rc-001, vector:dlsf_redirect_credentials/rc-002, vector:dlsf_redirect_credentials/rc-003, vector:dlsf_redirect_credentials/rc-004, vector:dlsf_redirect_credentials/rc-005, vector:dlsf_redirect_credentials/rc-006, vector:dlsf_redirect_credentials/rc-007
- DLSF-C-012: contract:dlsf-media-progress-pacing, vector:dlsf_progress_pacing/pp-001, vector:dlsf_progress_pacing/pp-002, vector:dlsf_progress_pacing/pp-003, vector:dlsf_progress_pacing/pp-004, vector:dlsf_progress_pacing/pp-005, vector:dlsf_progress_pacing/pp-006
- DLSF-C-020: contract:dlsf-never-replace, vector:dlsf_transfer_end/te-001, vector:dlsf_transfer_end/te-009, vector:dlsf_transfer_end/te-010, vector:dlsf_transfer_end/te-011
- DLSF-C-021: contract:dlsf-failure-warnings, vector:dlsf_warning_line/wl-001, vector:dlsf_warning_line/wl-002, vector:dlsf_warning_line/wl-003, vector:dlsf_warning_line/wl-004, vector:dlsf_warning_line/wl-005, vector:dlsf_warning_line/wl-006, vector:dlsf_warning_line/wl-007, vector:dlsf_warning_line/wl-008
- DLSF-C-022: measure:dlsf-download-memory
- DLSF-C-030: flow:dlsf-run-log-save, flow:dlsf-run-log-remote, contract:dlsf-run-log-address, vector:dlsf_run_log_address/ra-001, vector:dlsf_run_log_address/ra-002, vector:dlsf_run_log_address/ra-003, vector:dlsf_run_log_address/ra-004, vector:dlsf_run_log_address/ra-006
- DLSF-C-040: contract:dlsf-zip-upload-rules, vector:dlsf_zip_verdict/zv-001, vector:dlsf_zip_verdict/zv-002, vector:dlsf_zip_verdict/zv-003, vector:dlsf_zip_verdict/zv-004, vector:dlsf_zip_verdict/zv-005, vector:dlsf_zip_verdict/zv-007, vector:dlsf_zip_verdict/zv-008, vector:dlsf_zip_verdict/zv-009, vector:dlsf_zip_verdict/zv-010, vector:dlsf_zip_verdict/zv-011, vector:dlsf_zip_verdict/zv-012, vector:dlsf_zip_verdict/zv-013, vector:dlsf_zip_verdict/zv-014, vector:dlsf_zip_verdict/zv-015
- DLSF-C-041: contract:dlsf-release-zip-rules, vector:dlsf_zip_verdict/zv-016, vector:dlsf_zip_verdict/zv-017, vector:dlsf_zip_verdict/zv-018, vector:dlsf_zip_verdict/zv-019, vector:dlsf_zip_verdict/zv-020, vector:dlsf_zip_verdict/zv-022, vector:dlsf_zip_verdict/zv-023
- DLSF-C-042: measure:dlsf-archive-memory, contract:dlsf-zip-staging-cleanup
- DLSF-C-050: contract:dlsf-forwarded-ranges, contract:dlsf-forwarded-resume, measure:dlsf-forwarded-memory, contract:dlsf-forwarded-host-unreachable, vector:dlsf_forwarded_range/fr-001, vector:dlsf_forwarded_range/fr-002, vector:dlsf_forwarded_range/fr-003, vector:dlsf_forwarded_range/fr-004, vector:dlsf_forwarded_range/fr-005, vector:dlsf_forwarded_range/fr-006, vector:dlsf_forwarded_range/fr-007, vector:dlsf_forwarded_range/fr-010, vector:dlsf_forwarded_range/fr-011, vector:dlsf_forwarded_range/fr-012
- DLSF-C-101: inspect:dlsf-transfer-engineering, contract:dlsf-resume-continues, contract:dlsf-changed-source, contract:dlsf-never-replace, measure:dlsf-download-memory, vector:dlsf_resume_reply/rr-021
- DLSF-C-102: inspect:dlsf-download-list-writes, contract:dlsf-legacy-download-list, contract:dlsf-cancel-and-stop
- DLSF-C-103: inspect:dlsf-download-seams, contract:dlsf-disk-rule, contract:dlsf-rescan-and-provenance
- DLSF-C-104: inspect:dlsf-media-pacing-clock, contract:dlsf-media-progress-pacing
- DLSF-C-105: inspect:dlsf-warning-format, contract:dlsf-failure-warnings
- DLSF-C-106: inspect:dlsf-run-log-address-route, contract:dlsf-run-log-address, flow:dlsf-run-log-save, vector:dlsf_run_log_address/ra-005
- DLSF-C-107: inspect:dlsf-zip-reader-leaf, contract:dlsf-zip-upload-rules, contract:dlsf-release-zip-rules, measure:dlsf-archive-memory
- DLSF-C-108: inspect:dlsf-transfer-headers-one-place, contract:dlsf-forwarded-ranges, vector:dlsf_forwarded_range/fr-008, vector:dlsf_forwarded_range/fr-009
- DLSF-W-001: flow:dlsf-run-log-save, flow:dlsf-run-log-remote
