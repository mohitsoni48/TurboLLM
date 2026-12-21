# Trace · media generation · gallery

One line per requirement ID. Refs resolve to `### kind:name` blocks in `checks.md` and to vector cases in `vectors/`, checked by `tools/reference/mggl_*.py`. Fixtures come from `tools/reference/mggl_fixtures.py` and the parent's `tools/reference/mgen_fixtures.py`.

Revision 19: every owner question recorded at revision 6 is answered in the spec, so no `deferred:` ref remains; forks, hidden branches, the no-chat delete body, the type word, the import refusal strings, the content-hash mismatch and the Media entry's place are checked by the methods below.

- MGGL-C-001: flow:mggl-list-order-and-origins, flow:mggl-tile-marks, vector:mggl_filter/fl-001, vector:mggl_filter/fl-002, vector:mggl_filter/fl-008, vector:mggl_tile_label/tl-001, vector:mggl_tile_label/tl-002, vector:mggl_tile_label/tl-003, vector:mggl_tile_label/tl-004
- MGGL-C-002: flow:mggl-filters, vector:mggl_filter/fl-003, vector:mggl_filter/fl-004, vector:mggl_filter/fl-005, vector:mggl_filter/fl-006, vector:mggl_filter/fl-007, flow:mggl-shared-filter, vector:mggl_filter/fl-009, vector:mggl_filter/fl-010, vector:mggl_filter/fl-011, vector:mggl_filter/fl-012
- MGGL-C-003: flow:mggl-paging-prefetch, flow:mggl-scroll-stable, flow:mggl-grid-no-full-files, measure:mggl-first-tiles, vector:mggl_paging/pg-001, vector:mggl_paging/pg-002, vector:mggl_paging/pg-003, vector:mggl_paging/pg-004, vector:mggl_paging/pg-005, vector:mggl_paging/pg-006, vector:mggl_thumbnail_window/tw-001, vector:mggl_thumbnail_window/tw-002, vector:mggl_thumbnail_window/tw-003
- MGGL-C-004: inspect:mggl-thumbnail-image, flow:mggl-thumbnail-video-frame, flow:mggl-thumbnail-unavailable, vector:mggl_thumb_size/ts-001, vector:mggl_thumb_size/ts-002, vector:mggl_thumb_size/ts-003, vector:mggl_thumb_size/ts-004, vector:mggl_thumb_size/ts-005, vector:mggl_thumb_size/ts-006, vector:mggl_thumb_size/ts-007, vector:mggl_thumb_size/ts-008
- MGGL-C-005: flow:mggl-live-updates, flow:mggl-viewer-deleted-elsewhere, flow:mggl-reconnect-catch-up, flow:mggl-import-live-other-browser, vector:mggl_live_update/lu-001, vector:mggl_live_update/lu-002, vector:mggl_live_update/lu-003, vector:mggl_live_update/lu-004, vector:mggl_live_update/lu-005, vector:mggl_live_update/lu-006, vector:mggl_live_update/lu-007, vector:mggl_live_update/lu-008, vector:mggl_live_update/lu-009, vector:mggl_live_update/lu-010, flow:mggl-live-shared-references, vector:mggl_reference_delete/rd-001, vector:mggl_reference_delete/rd-002, vector:mggl_reference_delete/rd-003, vector:mggl_reference_delete/rd-004, vector:mggl_reference_delete/rd-007
- MGGL-C-006: flow:mggl-viewer-details, flow:mggl-viewer-video-controls, flow:mggl-viewer-next-in-filter, flow:mggl-shared-item-chat, vector:mggl_item_chat/ich-001, vector:mggl_item_chat/ich-002, vector:mggl_item_chat/ich-003
- MGGL-C-007: flow:mggl-open-in-chat, flow:mggl-shared-item-chat, vector:mggl_item_chat/ich-002, vector:mggl_item_chat/ich-004, vector:mggl_item_chat/ich-005, vector:mggl_item_chat/ich-006
- MGGL-C-008: flow:mggl-delete-one, flow:mggl-delete-many, flow:mggl-delete-races, flow:mggl-storage-figure, vector:mggl_delete_confirm/dc-001, vector:mggl_delete_confirm/dc-002, vector:mggl_delete_confirm/dc-003, vector:mggl_delete_confirm/dc-004, flow:mggl-delete-shared-and-api, vector:mggl_delete_confirm/dc-005, vector:mggl_delete_confirm/dc-006, vector:mggl_delete_confirm/dc-008
- MGGL-C-009: flow:mggl-storage-figure, flow:mggl-locale-sizes, vector:mggl_storage_figure/sf-001, vector:mggl_storage_figure/sf-002, vector:mggl_storage_figure/sf-005
- MGGL-C-010: contract:mggl-permission-denied
- MGGL-C-020: contract:mggl-download-bytes, flow:mggl-download-deleted, measure:mggl-download-memory, vector:mggl_download_name/dn-001, vector:mggl_download_name/dn-002, vector:mggl_download_name/dn-003, vector:mggl_download_name/dn-004, vector:mggl_download_name/dn-005
- MGGL-C-021: flow:mggl-metadata-notice
- MGGL-C-030: flow:mggl-export-dialog, vector:mggl_export_plan/ep-001, vector:mggl_export_plan/ep-002, vector:mggl_export_plan/ep-004, contract:mggl-export-hidden-branch, vector:mggl_export_plan/ep-009, vector:mggl_export_plan/ep-010
- MGGL-C-031: contract:mggl-export-text-only, vector:mggl_export_descriptions/ed-001, vector:mggl_export_descriptions/ed-003
- MGGL-C-032: contract:mggl-export-with-media, vector:mggl_export_descriptions/ed-002, contract:mggl-export-hidden-branch, contract:mggl-export-fork, vector:mggl_export_descriptions/ed-004, vector:mggl_export_descriptions/ed-005, vector:mggl_export_descriptions/ed-006, vector:mggl_export_plan/ep-011
- MGGL-C-033: measure:mggl-export-streaming
- MGGL-C-034: flow:mggl-export-snapshot-at-start, vector:mggl_export_plan/ep-003
- MGGL-C-035: flow:mggl-export-host-unreachable
- MGGL-C-036: flow:mggl-export-limits, flow:mggl-export-import-at-limit, vector:mggl_export_plan/ep-005, vector:mggl_export_plan/ep-006, vector:mggl_export_plan/ep-007, vector:mggl_export_plan/ep-008
- MGGL-C-040: contract:mggl-import-round-trip, vector:mggl_reference_delete/rd-005, vector:mggl_reference_delete/rd-006
- MGGL-C-041: contract:mggl-import-text-only
- MGGL-C-042: contract:mggl-import-bounds, vector:mggl_import_check/ic-001, vector:mggl_import_check/ic-002, vector:mggl_import_check/ic-003, vector:mggl_import_check/ic-004, vector:mggl_import_check/ic-005, vector:mggl_import_check/ic-006, vector:mggl_import_check/ic-007, vector:mggl_import_check/ic-008, vector:mggl_import_check/ic-009, vector:mggl_import_check/ic-010, vector:mggl_import_check/ic-011, vector:mggl_import_check/ic-012, vector:mggl_import_check/ic-013, vector:mggl_import_check/ic-014, vector:mggl_import_check/ic-015, vector:mggl_import_check/ic-016
- MGGL-C-043: flow:mggl-import-all-or-nothing
- MGGL-C-050: flow:mggl-phone-gallery-offline, vector:mggl_storage_figure/sf-003, vector:mggl_storage_figure/sf-004
- MGGL-C-051: flow:mggl-phone-delete-offline
- MGGL-C-052: flow:mggl-phone-import-forwarded, vector:mggl_reference_delete/rd-005, vector:mggl_reference_delete/rd-006
- MGGL-C-053: flow:mggl-phone-import-refusals, vector:mggl_import_refusal/ir-001, vector:mggl_import_refusal/ir-002, vector:mggl_import_refusal/ir-003, vector:mggl_import_refusal/ir-004, vector:mggl_import_refusal/ir-005
- MGGL-C-060: a11y:mggl-tiles-keyboard, a11y:mggl-dialog-focus, a11y:mggl-announcements, flow:mggl-type-word
- MGGL-C-061: flow:mggl-strings-from-keys, flow:mggl-locale-sizes, flow:mggl-type-word, vector:mggl_type_word/ty-001, vector:mggl_type_word/ty-002, vector:mggl_type_word/ty-003, vector:mggl_type_word/ty-004, vector:mggl_type_word/ty-005, vector:mggl_type_word/ty-006, vector:mggl_delete_confirm/dc-007
- MGGL-C-101: flow:mggl-list-order-and-origins, flow:mggl-filters, flow:mggl-paging-prefetch, flow:mggl-scroll-stable, flow:mggl-live-updates, flow:mggl-reconnect-catch-up, flow:mggl-storage-figure, contract:mggl-permission-denied, flow:mggl-shared-filter, flow:mggl-live-shared-references, flow:mggl-shared-item-chat
- MGGL-C-102: inspect:mggl-thumbnail-image, flow:mggl-thumbnail-unavailable, inspect:mggl-thumbnail-cache
- MGGL-C-104: contract:mggl-download-bytes, flow:mggl-viewer-video-controls, flow:mggl-phone-gallery-offline
- MGGL-C-105: contract:mggl-export-text-only, contract:mggl-export-with-media, measure:mggl-export-streaming, flow:mggl-export-limits, inspect:mggl-log-lines, contract:mggl-export-hidden-branch, contract:mggl-export-fork
- MGGL-C-106: contract:mggl-import-bounds, flow:mggl-import-all-or-nothing, contract:mggl-import-round-trip, inspect:mggl-log-lines
- MGGL-C-107: flow:mggl-delete-races, inspect:mggl-log-lines, flow:mggl-delete-shared-and-api, flow:mggl-delete-one
- MGGL-C-108: flow:mggl-phone-gallery-offline, flow:mggl-phone-delete-offline
- MGGL-C-109: a11y:mggl-tiles-keyboard, a11y:mggl-dialog-focus, a11y:mggl-announcements, flow:mggl-strings-from-keys, flow:mggl-type-word
- MGGL-C-110: flow:mggl-phone-import-forwarded, flow:mggl-phone-import-refusals, inspect:mggl-log-lines
- MGGL-W-001: flow:mggl-web-addresses, flow:mggl-web-mode-control
- MGGL-W-002: flow:mggl-web-remote-download, measure:mggl-web-download-page-memory, flow:mggl-web-export-download
- MGGL-W-003: flow:mggl-web-import-picker, measure:mggl-web-import-upload
- MGGL-W-004: flow:mggl-web-multi-select
- MGGL-A-001: flow:mggl-android-save-download
- MGGL-A-002: flow:mggl-android-save-export
- MGGL-A-003: flow:mggl-android-legacy-permission
- MGGL-A-004: flow:mggl-android-interrupted-save
- MGGL-A-006: flow:mggl-android-touch-select
- MGGL-A-007: flow:mggl-android-import-background
