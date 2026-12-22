// The offset of an IANA time zone from UTC at one instant, for names built in the page's local time (SF-5). A zone
// the runtime does not know is read as UTC.

export function utcOffsetMinutes(timeZone: string, at: number): number {
  const parts = zoneParts(timeZone, at)
  if (!parts) return 0
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second)
  return Math.round((asUtc - Math.floor(at / 1000) * 1000) / 60_000)
}

/** The local date `yyyy-MM-dd` of `at` in `timeZone`. */
export function localDate(timeZone: string, at: number): string {
  const local = new Date(at + utcOffsetMinutes(timeZone, at) * 60_000)
  return local.toISOString().slice(0, 10)
}

function zoneParts(timeZone: string, at: number): Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number> | null {
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
  const values = Object.fromEntries(format.formatToParts(new Date(at)).map((part) => [part.type, Number(part.value)]))
  return { year: values.year, month: values.month, day: values.day, hour: values.hour, minute: values.minute, second: values.second }
}
