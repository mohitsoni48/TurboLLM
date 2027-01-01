// A string key with its arguments, filled by the strings catalogue at render time.

export interface KeyedText {
  key: string
  args: Record<string, string | number>
}
