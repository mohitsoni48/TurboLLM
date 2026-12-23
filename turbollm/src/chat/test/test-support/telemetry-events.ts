// A telemetry event the schema accepts (as src/telemetry/queue.test.ts builds one), with field values a log line must
// never hold (CHEF-C-041.2).
export const EVENT_VALUES = { machineId: '11111111-2222-3333-4444-555555555555', version: '9.8.7', os: 'chefos/x64' }

export function queuedEvent(): Record<string, unknown> {
  return {
    schema: 1,
    event: 'app_first_run',
    ts: '2026-07-29T12:00:00.000Z',
    machineId: EVENT_VALUES.machineId,
    app: { version: EVENT_VALUES.version, os: EVENT_VALUES.os },
  }
}
