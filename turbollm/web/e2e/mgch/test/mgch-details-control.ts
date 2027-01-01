// The Details route control's wire (checks.md, Harness): the three answers flow:mgch-details-failure arms for the next
// Details read, and the dev server path that arms one. Shared by the stack (which answers) and the checks (which arm).
export const DETAILS_CONTROL_PATH = '/__mgch/details-route'

export const DETAILS_ROUTE_ANSWERS = ['error_500', 'flat_summary', 'no_answer'] as const
export type DetailsRouteAnswer = (typeof DETAILS_ROUTE_ANSWERS)[number]

export function isDetailsRouteAnswer(value: unknown): value is DetailsRouteAnswer {
  return (DETAILS_ROUTE_ANSWERS as readonly unknown[]).includes(value)
}
