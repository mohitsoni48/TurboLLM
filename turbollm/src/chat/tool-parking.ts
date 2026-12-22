// A round's parked tool calls (media generation in chat, MGCH-C-003.3, MGCH-C-004.2): a generate call submits its job
// and answers with a provisional result and a `settle` (TurnTool.run). Once every call of the round was made, the
// turn parks (no request of its on the engine), waits for all of them, and puts each final result where the
// provisional one stood: the stored call, the message the model reads next, and the call's last `tool_call` frame.
import type { ToolCallRecord } from './db'
import type { EmitSink } from './emit-sink'
import type { TurnToolSettled } from '../tools/execute-with-approval'

export interface ParkedCall {
  settle: () => Promise<TurnToolSettled>
  /** The call as the reply stores it. */
  record: ToolCallRecord
  /** The tool message the model reads next. */
  message: { content: unknown }
  /** The call as the round reports it (GenerationPersistence.appendToolRound). */
  settled: { result: string }
}

export interface ParkingPorts {
  emit: EmitSink
  /** Told true before the wait and false after it, however it ended. */
  onPark(parked: boolean): void
}

/** Waits for every parked call of the round and records each one's final result. */
export async function settleParkedCalls(parked: readonly ParkedCall[], ports: ParkingPorts): Promise<void> {
  ports.onPark(true)
  let outcomes: TurnToolSettled[]
  try {
    outcomes = await Promise.all(parked.map((call) => call.settle()))
  } finally {
    ports.onPark(false)
  }
  for (const [index, call] of parked.entries()) {
    const { result, error } = outcomes[index]
    call.record.result = error ? undefined : result
    call.record.error = error
    call.message.content = result
    call.settled.result = result
    const { id, name, args } = call.record
    await ports.emit({ event: 'tool_call', data: { id, name, args, status: error ? 'error' : 'done', result } })
  }
}
