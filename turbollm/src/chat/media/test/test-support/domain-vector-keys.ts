// The vector files of media-generation/chat spell their fields in snake_case; the planned domain modules
// (turbollm/src/chat/media/domain/) speak camelCase TypeScript. The vector tests convert at this one seam so the
// comparison stays a plain deepEqual of the vector's expect object.

/** `skillsTurnedOn` -> `skills_turned_on`. */
export function snakeCaseKey(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
}

/** `skills_turned_on` -> `skillsTurnedOn`. */
export function camelCaseKey(key: string): string {
  return key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

/** The same object with its own keys (not nested ones) in snake_case, as a vector's expect object spells them. */
export function withSnakeCaseKeys(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [snakeCaseKey(key), field]))
}

/** The same object with its own keys (not nested ones) in camelCase, as the domain modules take their input. */
export function withCamelCaseKeys(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [camelCaseKey(key), field]))
}
